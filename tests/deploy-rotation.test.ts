import { test } from "node:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("Deployment rotation preserves running/distinct rollback images and unrelated backups", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jorik-rotation-"));
  try {
    const shell = fs.readFileSync("deploy/ci/deploy.sh", "utf8");
    const code = shell
      .split(
        "python3 - \"$base\" <<'PY' || echo 'Warning: Jorik CI rotation was incomplete'\n",
      )[1]
      .split("\nPY\n")[0];
    const fixture = `import pathlib,subprocess,sys,json
base=pathlib.Path(sys.argv[1]); root=base/'backups'; root.mkdir()
for n in range(12): (root/('ci-202612%02d-120000-'%(n+1)+'a'*40)).mkdir()
(root/'manual-backup').mkdir()
(root/('ci-20261101-120000-'+'b'*40)).symlink_to(base,target_is_directory=True)
rows=['jorik:rollback-ci-20261215-120000 current','jorik:rollback-ci-20261214-120000 previous1','jorik:rollback-ci-20261213-120000 previous1','jorik:rollback-ci-20261212-120000 previous2','jorik:rollback-ci-20261211-120000 previous3','jorik:rollback-ci-20261210-120000 old','jorik:git-'+ 'c'*40+' old','jorik:manual old','other:latest other']
removed=[]
def output(args,**kwargs):
 assert args[0]=='/usr/local/bin/docker'
 if args[1]=='inspect': return 'current'
 if args[1]=='images': return '\\n'.join(rows)
 raise AssertionError(args)
def run(args,**kwargs): removed.append(args[-1])
subprocess.check_output=output;subprocess.run=run
exec(${JSON.stringify(code)})
assert removed==['jorik:rollback-ci-20261210-120000','jorik:git-'+'c'*40],removed
assert len([p for p in root.iterdir() if p.is_dir() and not p.is_symlink() and p.name.startswith('ci-')])==10
assert (root/'manual-backup').exists()
assert (root/('ci-20261101-120000-'+'b'*40)).is_symlink()
`;
    execFileSync("python3", ["-c", fixture, dir], { stdio: "pipe" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
