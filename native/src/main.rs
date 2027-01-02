#![forbid(unsafe_code)]

mod scan;

use globset::{GlobBuilder, GlobSet, GlobSetBuilder};
use ignore::{WalkBuilder, WalkState};
use serde::Deserialize;
use serde_json::{Value, json};
use std::ffi::{OsStr, OsString};
use std::fs::{self, Metadata};
use std::io::{self, BufRead, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

const MAX_INPUT: u64 = 96 * 1024;
const MAX_OUTPUT: usize = 16 * 1024 * 1024;
const VCS: [&str; 6] = [".git", ".svn", ".hg", ".bzr", ".jj", ".sl"];

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Tool {
    Glob,
    Grep,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    v: u8,
    tool: Tool,
    root: Option<PathBuf>,
    scope: Option<String>,
    filters: Option<Vec<String>>,
    pattern: Option<String>,
    literal: Option<bool>,
    case_sensitive: Option<bool>,
    view: Option<String>,
    context: Option<usize>,
    sort: Option<String>,
    stop_after: Option<usize>,
}

fn reserved(name: &OsStr) -> bool {
    VCS.iter()
        .any(|item| name.eq_ignore_ascii_case(OsStr::new(item)))
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn validate_root(base: &Path, root: &Path) -> Result<PathBuf, &'static str> {
    let mut path = base.to_path_buf();
    for component in root.components() {
        match component {
            Component::CurDir => continue,
            Component::Normal(name) if !reserved(name) => path.push(name),
            _ => return Err("invalid search root"),
        }
        let meta = fs::symlink_metadata(&path).map_err(|_| "search root unavailable")?;
        if linked(&meta) || !(meta.is_dir() || meta.is_file()) {
            return Err("unsupported search root");
        }
    }
    Ok(path)
}

// 文件名和相对路径分开编译，正向过滤不能改变目录忽略策略。
struct Filters {
    names: GlobSet,
    paths: GlobSet,
    roots: Vec<OsString>,
}
impl Filters {
    fn new(patterns: &[String]) -> Result<Self, &'static str> {
        let mut names = GlobSetBuilder::new();
        let mut paths = GlobSetBuilder::new();
        let mut roots = Vec::new();
        if patterns.len() > 16 {
            return Err("too many filters");
        }
        for raw in patterns {
            if raw.is_empty() || raw.len() > 512 || raw.contains('\0') {
                return Err("invalid filter");
            }
            let pat = raw.replace('\\', "/");
            let glob = GlobBuilder::new(&pat)
                .literal_separator(true)
                .backslash_escape(false)
                .build()
                .map_err(|_| "invalid glob")?;
            if let Some((dir, _)) = pat.split_once('/') {
                if !dir.is_empty() && !dir.contains(['*', '?', '[', '{']) {
                    roots.push(OsString::from(dir));
                }
                paths.add(glob);
            } else {
                names.add(glob);
            }
        }
        // 只要有一个模式可能跨目录匹配，就不能剪枝。
        if roots.len() != patterns.len() {
            roots.clear();
        }
        Ok(Self {
            roots,
            names: names.build().map_err(|_| "invalid name filters")?,
            paths: paths.build().map_err(|_| "invalid path filters")?,
        })
    }
    fn accepts(&self, path: &Path, root: &Path) -> bool {
        let name = path.file_name().unwrap_or_default();
        if self.paths.is_empty() {
            return self.names.is_empty() || self.names.is_match(name);
        }
        if self.names.is_match(name) {
            return true;
        }
        let rel = path
            .strip_prefix(root)
            .ok()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new(name));
        self.paths.is_match(rel)
    }
}

struct FileResult {
    path: String,
    modified: Option<SystemTime>,
    count: usize,
    rows: Vec<scan::Row>,
}

#[derive(Default)]
struct Answers {
    files: Vec<FileResult>,
    hits: usize,
    bytes: usize,
    partial: Option<&'static str>,
    stop: bool,
}

// 控制字符最多转义为六个字节。为帧头和各行的数字字段另留空间。
fn json_cost(text: &str) -> usize {
    text.bytes()
        .map(|b| match b {
            0..=31 => 6,
            b'"' | b'\\' => 2,
            _ => 1,
        })
        .sum()
}

impl Answers {
    fn add(&mut self, mut file: FileResult, stop_after: usize) -> WalkState {
        if self.stop {
            return WalkState::Quit;
        }
        let limit = MAX_OUTPUT - 512;
        self.bytes += json_cost(&file.path) + 64;
        if self.bytes > limit || self.files.len() >= 100_000 {
            self.stop = true;
        } else {
            for (i, row) in file.rows.iter().enumerate() {
                self.bytes += json_cost(&row.text) + file.path.len() + 112;
                if self.bytes <= limit {
                    continue;
                }
                file.rows.truncate(i);
                file.count = file.rows.iter().filter(|r| r.byte_offset.is_some()).count();
                self.stop = true;
                break;
            }
            if file.count > 0 {
                self.hits += file.count;
                self.files.push(file);
            }
        }
        if self.stop {
            self.partial = Some("result limit reached; narrow the search");
            WalkState::Quit
        } else if stop_after > 0 && self.hits >= stop_after {
            self.partial = Some("locate stopped early");
            self.stop = true;
            WalkState::Quit
        } else {
            WalkState::Continue
        }
    }

    fn finish(mut self, view: &str) -> Value {
        self.files.sort_unstable_by(|a, b| {
            b.modified
                .cmp(&a.modified)
                .then_with(|| a.path.cmp(&b.path))
        });
        let mut out = match self.partial {
            Some(reason) => json!({"v":1,"complete":false,"reason":reason,"atLeast":self.hits}),
            None => json!({"v":1,"complete":true,"total":self.hits}),
        };
        match view {
            "files" => {
                out["paths"] = Value::Array(
                    self.files
                        .into_iter()
                        .map(|f| Value::String(f.path))
                        .collect(),
                )
            }
            "count" => {
                out["counts"] = Value::Array(
                    self.files
                        .into_iter()
                        .map(|f| json!({"path":f.path,"count":f.count}))
                        .collect(),
                )
            }
            _ => {
                // 路径每文件只传一次。页码和授权由 DSH 管理，进程不保存快照。
                out["groups"] = Value::Array(
                    self.files
                        .into_iter()
                        .map(|f| json!({"path":f.path,"rows":f.rows}))
                        .collect(),
                );
            }
        }
        out
    }
}

fn search(base: &Path, query: Query) -> Result<Value, &'static str> {
    let root = query.root.as_deref().unwrap_or(Path::new("."));
    let glob = query.tool == Tool::Glob;
    let view = query
        .view
        .as_deref()
        .unwrap_or(if glob { "files" } else { "content" });
    let order = query.sort.as_deref().unwrap_or("path");
    let scope = query.scope.as_deref().unwrap_or("project");
    let early = query.stop_after.unwrap_or(0);
    if query.v != 1
        || root.as_os_str().is_empty()
        || root == Path::new("-")
        || root.as_os_str().len() > 4096
        || !matches!(scope, "project" | "all")
        || !matches!(view, "content" | "files" | "count" | "definitions")
        || !matches!(order, "path" | "modified")
        || (glob && view != "files")
        || early > 200
        || query.context.unwrap_or(0) > 10
    {
        return Err("invalid search parameters");
    }
    let early = if view == "count" || order == "modified" {
        0
    } else {
        early
    };
    let patterns = query.filters.as_deref().unwrap_or_default();
    let mut filters = Filters::new(patterns)?;
    let roots = std::mem::take(&mut filters.roots);
    let scanner = if glob {
        None
    } else {
        Some(scan::Scanner::new(&query, view)?)
    };
    let absolute = validate_root(base, root)?;
    let root = absolute.as_path();
    let results = Mutex::new(Answers::default());
    let mut walk = WalkBuilder::new(root);
    let threads = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(4);
    walk.hidden(false)
        .follow_links(false)
        .require_git(false)
        .git_global(false)
        .git_ignore(scope == "project")
        .ignore(scope == "project")
        .git_exclude(scope == "project")
        .parents(scope == "project")
        .filter_entry(move |e| {
            !reserved(e.file_name())
                && (roots.is_empty()
                    || e.depth() != 1
                    || !e.file_type().is_some_and(|t| t.is_dir())
                    || roots.iter().any(|name| name == e.file_name()))
        })
        .threads(threads);
    if scope == "project" {
        walk.add_custom_ignore_filename(".rgignore");
    }
    if glob && patterns.is_empty() {
        walk.max_depth(Some(1));
    }
    let visitor = || {
        let mut buffer = Vec::new();
        let scanner = scanner.clone();
        let answers = &results;
        let filters = &filters;
        move |item: Result<ignore::DirEntry, ignore::Error>| {
            let skip = |reason| {
                answers.lock().unwrap().partial = Some(reason);
                WalkState::Continue
            };
            let entry = match item {
                Ok(e) => e,
                Err(_) => return skip("some paths were inaccessible"),
            };
            if entry.error().is_some() {
                return skip("invalid ignore rules");
            }
            if !entry.file_type().is_some_and(|t| t.is_file())
                || !filters.accepts(entry.path(), root)
            {
                return WalkState::Continue;
            }
            let path = entry.path();
            let Some(raw) = path.strip_prefix(base).ok().and_then(Path::to_str) else {
                return skip("non-UTF-8 path");
            };
            let path_str = if cfg!(windows) {
                raw.replace('\\', "/")
            } else {
                raw.to_owned()
            };
            let mut file = FileResult {
                path: path_str,
                modified: None,
                count: 1,
                rows: vec![],
            };
            if order == "modified" {
                file.modified = entry.metadata().ok().and_then(|info| info.modified().ok());
                if file.modified.is_none() {
                    return skip("modification time unavailable");
                }
            }
            if let Some(scanner) = &scanner {
                let remaining = if early == 0 {
                    usize::MAX
                } else {
                    early.saturating_sub(answers.lock().unwrap().hits)
                };
                if remaining == 0 {
                    return WalkState::Quit;
                }
                match scanner.scan(path, &mut buffer, remaining) {
                    Ok((0, _, _)) => return WalkState::Continue,
                    Ok((count, rows, truncated)) => {
                        if truncated {
                            answers.lock().unwrap().partial =
                                Some("matching rows limited; narrow the search");
                        }
                        file.count = count;
                        file.rows = rows;
                    }
                    Err(reason) => return skip(reason),
                }
            }
            answers.lock().unwrap().add(file, early)
        }
    };
    // 定位和 macOS 文件名遍历避免创建线程及等待工作队列清空。
    if early > 0 || threads == 1 || (glob && cfg!(target_os = "macos")) {
        let mut visit = visitor();
        for entry in walk.build() {
            if matches!(visit(entry), WalkState::Quit) {
                break;
            }
        }
    } else {
        walk.build_parallel().run(|| Box::new(visitor()));
    }
    Ok(results.into_inner().unwrap().finish(view))
}

fn main() -> io::Result<()> {
    // 工作区由宿主确定，绝不从查询帧中切换。进程本身不占用工作区目录句柄。
    let base = match std::env::args_os().nth(1) {
        Some(path) => PathBuf::from(path),
        None => std::env::current_dir()?,
    };
    if !base.is_absolute() {
        return Err(io::Error::other("invalid workspace"));
    }
    let mut stdin = io::stdin().lock();
    let mut stdout = io::stdout().lock();
    loop {
        let mut input = Vec::new();
        let size = (&mut stdin)
            .take(MAX_INPUT + 2)
            .read_until(b'\n', &mut input)?;
        if size == 0 {
            return Ok(());
        }
        if size as u64 > MAX_INPUT + u64::from(input.ends_with(b"\n")) {
            return Err(io::Error::other("request too large"));
        }
        let answer = serde_json::from_slice(&input)
            .map_err(|_| "invalid search request")
            .and_then(|query| search(&base, query))
            .unwrap_or_else(|error| json!({"v":1,"error":error}));
        let bytes = serde_json::to_vec(&answer)?;
        if bytes.len() > MAX_OUTPUT {
            stdout.write_all(br#"{"v":1,"error":"result too large; narrow the search"}"#)?;
        } else {
            stdout.write_all(&bytes)?;
        }
        stdout.write_all(b"\n")?;
        stdout.flush()?;
    }
}
