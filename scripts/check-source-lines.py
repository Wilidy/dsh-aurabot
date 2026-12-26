import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXTENSIONS = {
    ".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs",
    ".css", ".scss", ".less", ".vue", ".svelte", ".html", ".py",
    ".sh", ".ps1", ".bat", ".cmd", ".sql", ".rs", ".go", ".java",
    ".c", ".h", ".cpp", ".cs", ".kt", ".swift", ".lua", ".php",
}


def sources(repo):
    output = subprocess.check_output(
        ["git", "-C", str(repo), "ls-files", "--cached", "--others", "--exclude-standard", "-z"]
    )
    for name in output.decode("utf-8").split("\0"):
        file = repo / name
        if file.suffix.lower() in EXTENSIONS and not file.is_symlink() and file.is_file():
            yield file


def main():
    parser = argparse.ArgumentParser(description="检查 Git 跟踪的源码及尚未提交的新源码行数")
    parser.add_argument("repositories", nargs="*", type=Path)
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()
    repos = args.repositories or [ROOT]
    if not args.repositories:
        for project in [ROOT.parent / "dsh-aurabot-qq-market-dev",
                        ROOT / "plugins/shangxueink/dsh-aurabot-qq-market-dev-plugins"]:
            if (project / ".git").exists():
                repos.append(project)
    files = {file for repo in repos for file in sources(repo.resolve())}
    oversized = []
    for file in files:
        with file.open("r", encoding="utf-8-sig", errors="replace") as stream:
            count = sum(1 for _ in stream)
        if count > args.limit:
            oversized.append({"path": file.as_posix(), "lines": count})
    oversized.sort(key=lambda row: (-row["lines"], row["path"]))
    if args.json:
        print(json.dumps({"checked": len(files), "limit": args.limit, "oversized": oversized}))
    else:
        for row in oversized:
            print(f"{row['lines']:6}  {row['path']}")
        print(f"检查 {len(files)} 个文件，超过 {args.limit} 行的有 {len(oversized)} 个。")
    return int(bool(oversized))


if __name__ == "__main__":
    sys.exit(main())
