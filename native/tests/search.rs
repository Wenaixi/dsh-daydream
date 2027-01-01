use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use tempfile::TempDir;

fn run(dir: &Path, query: Value) -> Value {
    let mut child = Command::new(env!("CARGO_BIN_EXE_dd-search"))
        .current_dir(dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(query.to_string().as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["v"], 1);
    result
}

fn repo() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    for name in ["src", "build", ".git"] {
        fs::create_dir(p.join(name)).unwrap();
    }
    fs::write(p.join(".gitignore"), "build/\n").unwrap();
    fs::write(p.join(".dot.ts"), "unrelated").unwrap();
    fs::write(
        p.join("src/中 文.ts"),
        "before\r\nfunction Find() {}\r\nmid\nfind find\nafter\n",
    )
    .unwrap();
    fs::write(p.join("build/out.ts"), "find").unwrap();
    fs::write(p.join(".git/internal.ts"), "find").unwrap();
    dir
}

#[test]
fn project_filter_respects_ignores_even_with_positive_globs() {
    let d = repo();
    let mut q = json!({"v":1,"tool":"glob","filters":["*.ts","src/**"]});
    assert_eq!(
        run(d.path(), q.clone())["paths"],
        json!([".dot.ts", "src/中 文.ts"])
    );
    q["scope"] = json!("all");
    assert_eq!(
        run(d.path(), q)["paths"],
        json!([".dot.ts", "build/out.ts", "src/中 文.ts"])
    );
}

#[test]
fn context_is_merged_and_matches_are_lines() {
    let d = repo();
    let mut q = json!({"v":1,"tool":"grep","pattern":"find","caseSensitive":false,"context":1});
    let result = run(d.path(), q.clone());
    assert_eq!(result["total"], 2);
    let lines = result["groups"][0]["rows"].as_array().unwrap();
    assert_eq!(lines.len(), 5);
    assert_eq!(lines[1]["byteOffset"], 9);
    assert!(lines[2].get("byteOffset").is_none());
    q["view"] = json!("count");
    assert_eq!(
        run(d.path(), q)["counts"],
        json!([{"path":"src/中 文.ts","count":2}])
    );
}

#[test]
fn locate_never_fabricates_an_exact_total() {
    let d = repo();
    let out = run(
        d.path(),
        json!({"v":1,"tool":"glob","filters":["*"],"stopAfter":1}),
    );
    assert_eq!(out["complete"], false);
    assert_eq!(out["atLeast"], 1);
    assert!(out.get("total").is_none());
}

#[test]
fn invalid_input_is_not_a_successful_empty_result() {
    let d = repo();
    for q in [
        json!({"v":1,"tool":"grep","pattern":"["}),
        json!({"v":1,"tool":"glob","root":".."}),
        json!({"v":1,"tool":"glob","root":".git"}),
        json!({"v":2,"tool":"glob"}),
    ] {
        assert!(run(d.path(), q)["error"].is_string());
    }
}

#[test]
fn explicit_root_and_single_level_browse_stay_scoped() {
    let d = repo();
    let top = run(d.path(), json!({"v":1,"tool":"glob"}));
    assert_eq!(top["paths"], json!([".dot.ts", ".gitignore"]));
    let sub = run(d.path(), json!({"v":1,"tool":"glob","root":"build"}));
    assert_eq!(sub["paths"], json!(["build/out.ts"]));
}

#[test]
fn byte_windows_and_binary_detection_use_real_file_bytes() {
    let d = repo();
    fs::write(d.path().join("bin"), b"needle\0").unwrap();
    fs::write(d.path().join("long"), "字".repeat(4000) + "needle").unwrap();
    let out = run(d.path(), json!({"v":1,"tool":"grep","pattern":"needle"}));
    assert_eq!(out["total"], 1);
    let hit = &out["groups"][0]["rows"][0];
    assert_eq!(hit["byteOffset"], 12000);
    assert!(hit["text"].as_str().unwrap().ends_with("needle"));
    assert!(hit["windowStart"].as_u64().unwrap() > 0);
}

#[test]
fn skipped_file_becomes_partial_not_zero_hits() {
    let d = repo();
    fs::File::create(d.path().join("large"))
        .unwrap()
        .set_len(17 << 20)
        .unwrap();
    let out = run(d.path(), json!({"v":1,"tool":"grep","pattern":"absent"}));
    assert_eq!(out["complete"], false);
    assert_eq!(out["atLeast"], 0);
    assert!(out["reason"].is_string());
    assert!(out.get("total").is_none());
}

#[test]
fn utf16_bom_is_text_on_both_byte_orders() {
    let d = repo();
    for big in [false, true] {
        let bytes: Vec<u8> = "\u{feff}中文 hit\n"
            .encode_utf16()
            .flat_map(|u| {
                if big {
                    u.to_be_bytes()
                } else {
                    u.to_le_bytes()
                }
            })
            .collect();
        fs::write(d.path().join("utf16.txt"), bytes).unwrap();
        let out = run(d.path(), json!({"v":1,"tool":"grep","pattern":"hit"}));
        assert_eq!(out["total"], 1);
        assert_eq!(out["groups"][0]["rows"][0]["text"], "中文 hit");
    }
}

#[test]
fn dense_results_preserve_the_prefix_and_report_incompleteness() {
    let d = repo();
    fs::write(d.path().join("dense"), "match\n".repeat(33_000)).unwrap();
    let out = run(d.path(), json!({"v":1,"tool":"grep","pattern":"match"}));
    assert_eq!(out["complete"], false);
    assert_eq!(out["atLeast"], 32_768);
    assert_eq!(out["groups"][0]["rows"][0]["line"], 1);
}

#[test]
fn json_budget_preserves_rows_even_when_escaping_expands_them() {
    let d = repo();
    let line = format!("hit{}\n", "\u{1}".repeat(500));
    fs::write(d.path().join("escaped"), line.repeat(30_000)).unwrap();
    let out = run(d.path(), json!({"v":1,"tool":"grep","pattern":"hit"}));
    assert_eq!(out["complete"], false);
    let rows = out["groups"][0]["rows"].as_array().unwrap();
    assert!(!rows.is_empty());
    assert_eq!(out["atLeast"], rows.len());
    assert_eq!(rows[0]["line"], 1);
}

#[test]
fn scoped_patterns_prune_only_unrelated_subtrees() {
    let d = repo();
    let other = d.path().join("other");
    fs::create_dir(&other).unwrap();
    fs::write(other.join(".ignore"), "[z-a]\n").unwrap();
    fs::write(other.join("file.ts"), "find").unwrap();
    let mut q = json!({"v":1,"tool":"glob","filters":["src/**","build/**"]});
    let out = run(d.path(), q.clone());
    assert_eq!(out["complete"], true);
    assert_eq!(out["paths"], json!(["src/中 文.ts"]));
    fs::write(other.join(".ignore"), "").unwrap();
    for filters in [json!(["src/**", "file.ts"]), json!(["**/file.ts"])] {
        q["filters"] = filters;
        let out = run(d.path(), q.clone());
        assert_eq!(out["paths"][0], "other/file.ts");
    }
}

#[test]
fn one_process_answers_separate_requests_without_cross_talk() {
    let d = repo();
    let mut child = Command::new(env!("CARGO_BIN_EXE_dd-search"))
        .current_dir(d.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    for pattern in ["Find", "absent", "find"] {
        let q = json!({"v":1,"tool":"grep","pattern":pattern});
        writeln!(input, "{q}").unwrap();
    }
    drop(input);
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    let totals: Vec<Value> = std::str::from_utf8(&output.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap()["total"].clone())
        .collect();
    assert_eq!(totals, vec![json!(1), json!(0), json!(1)]);
}

#[cfg(unix)]
#[test]
fn links_are_not_traversed_or_accepted_as_roots() {
    let d = repo();
    std::os::unix::fs::symlink("src", d.path().join("alias")).unwrap();
    let out = run(d.path(), json!({"v":1,"tool":"grep","pattern":"Find"}));
    assert_eq!(out["total"], 1);
    let out = run(d.path(), json!({"v":1,"tool":"glob","root":"alias"}));
    assert!(out["error"].is_string());
}
