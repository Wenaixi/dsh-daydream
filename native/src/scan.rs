use crate::{Query, linked};
use memchr::memchr;
use regex::bytes::{Regex, RegexBuilder};
use serde::Serialize;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;

const MAX_FILE: u64 = 16 * 1024 * 1024;
const MAX_ROWS: usize = 32_768;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    line: usize,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub byte_offset: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    window_start: Option<usize>,
}

impl Row {
    fn new(line: usize, raw: &[u8], offset: Option<usize>) -> Self {
        let Ok(text) = std::str::from_utf8(raw) else {
            return Self {
                line,
                text: "（非 UTF-8 行）".into(),
                byte_offset: offset,
                window_start: None,
            };
        };
        let mut start = offset.unwrap_or(0).saturating_sub(128);
        if text.len() <= 512 {
            start = 0;
        }
        while !text.is_char_boundary(start) {
            start += 1;
        }
        let mut end = (start + 512).min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        Self {
            line,
            text: text[start..end].into(),
            byte_offset: offset,
            window_start: (text.len() > 512).then_some(start),
        }
    }
}

#[derive(Clone)]
pub struct Scanner {
    matcher: Regex,
    plain: bool,
    declaration: Option<Regex>,
    context: usize,
    files_only: bool,
    count_only: bool,
}

impl Scanner {
    pub fn new(query: &Query, view: &str) -> Result<Self, &'static str> {
        let pattern = query
            .pattern
            .as_deref()
            .filter(|s| !s.is_empty() && s.len() <= 4096 && !s.contains('\0'))
            .ok_or("invalid pattern")?;
        let source = if query.literal == Some(true) {
            regex::escape(pattern)
        } else {
            pattern.to_owned()
        };
        let matcher = RegexBuilder::new(&source)
            .case_insensitive(query.case_sensitive == Some(false))
            .size_limit(8 << 20)
            .build()
            .map_err(|_| "invalid or oversized regex")?;
        let declaration = (view == "definitions").then(|| {
            Regex::new(concat!(
                r"^\s*(?:(?:export|public|private|static|async|default|pub)\s+)*",
                r"(?:function|class|interface|type|enum|const|let|var|def|fn|struct|func|trait|impl|module)\s+"
            )).unwrap()
        });
        Ok(Self {
            matcher,
            plain: query.literal == Some(true) || regex::escape(pattern) == pattern,
            declaration,
            context: if view == "content" {
                query.context.unwrap_or(0)
            } else {
                0
            },
            files_only: view == "files",
            count_only: view == "count",
        })
    }

    pub fn scan(
        &self,
        path: &Path,
        buf: &mut Vec<u8>,
        limit: usize,
    ) -> Result<(usize, Vec<Row>, bool), &'static str> {
        let meta = fs::symlink_metadata(path).map_err(|_| "file metadata unavailable")?;
        if linked(&meta) || !meta.is_file() {
            return Err("unsupported file");
        }
        if meta.len() > MAX_FILE {
            return Err("files over 16 MiB skipped");
        }
        buf.clear();
        File::open(path)
            .and_then(|f| f.take(MAX_FILE + 1).read_to_end(buf))
            .map_err(|_| "file read failed")?;
        if buf.len() as u64 > MAX_FILE {
            return Err("files over 16 MiB skipped");
        }
        // BOM 先于二进制判定；返回位置按解码后的 UTF-8 字节计。
        let decoded;
        let buf = if buf.starts_with(b"\xff\xfe") || buf.starts_with(b"\xfe\xff") {
            if !buf.len().is_multiple_of(2) {
                return Err("incomplete UTF-16 file");
            }
            let big = buf[0] == 0xfe;
            let units = buf[2..].as_chunks::<2>().0.iter().map(|&bytes| {
                if big {
                    u16::from_be_bytes(bytes)
                } else {
                    u16::from_le_bytes(bytes)
                }
            });
            decoded = char::decode_utf16(units)
                .collect::<Result<String, _>>()
                .map_err(|_| "invalid UTF-16 file")?;
            decoded.as_bytes()
        } else {
            buf.strip_prefix(b"\xef\xbb\xbf").unwrap_or(buf)
        };
        if memchr(0, buf).is_some() {
            return Ok((0, vec![], false));
        }
        // 含锚点或跨行语义的正则不能用整文件阴性结果排除逐行命中。
        if self.plain && !self.matcher.is_match(buf) {
            return Ok((0, vec![], false));
        }
        let mut hits = 0;
        let mut rows = Vec::new();
        let mut previous = std::collections::VecDeque::with_capacity(self.context);
        let mut until = 0;
        let mut cursor = 0;
        let mut line = 0;
        while cursor < buf.len() && (hits < limit || line < until) {
            line += 1;
            let end = memchr(b'\n', &buf[cursor..]).map_or(buf.len(), |n| cursor + n);
            let raw = &buf[cursor..end];
            let text = raw.strip_suffix(b"\r").unwrap_or(raw);
            cursor = end + 1;
            let hit = self
                .matcher
                .find(text)
                .filter(|_| self.declaration.as_ref().is_none_or(|r| r.is_match(text)));
            if let Some(found) = hit {
                if hits >= limit {
                    break;
                }
                if self.files_only {
                    return Ok((1, vec![], false));
                }
                if !self.count_only && rows.len() + previous.len() >= MAX_ROWS {
                    return Ok((hits, rows, true));
                }
                hits += 1;
                if self.count_only {
                    continue;
                }
                for (number, bytes) in previous.drain(..) {
                    rows.push(Row::new(number, bytes, None));
                }
                rows.push(Row::new(line, text, Some(found.start())));
                until = line + self.context;
            } else if line <= until {
                if rows.len() >= MAX_ROWS {
                    return Ok((hits, rows, true));
                }
                rows.push(Row::new(line, text, None));
            } else if self.context > 0 {
                if previous.len() == self.context {
                    previous.pop_front();
                }
                previous.push_back((line, text));
            }
        }
        Ok((hits, rows, false))
    }
}
