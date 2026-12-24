import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const marker = "<!-- pr-ui-review:v1 -->\n";
const archive = /^<!-- pr-ui-review:superseded-by:(\d+) -->\n/;
const detailsEnd = "\n\n</details>";
const screenshotBranch = "pr-screenshots";
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function run(command, args, input) {
  const result = spawnSync(command, args, { input, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.trim() || `${command} 종료 코드 ${result.status}`);
  return result.stdout;
}

function commit(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("전체 커밋 SHA가 필요합니다.");
  run("git", ["cat-file", "-e", `${sha}^{commit}`]);
  return sha;
}

function scope(base, head, before) {
  commit(base);
  commit(head);
  if (before !== undefined) commit(before);
  const mergeBase = run("git", ["merge-base", base, head]).trim();
  const triggerBase = before ?? mergeBase;
  const prPaths = changedPaths(mergeBase, head);
  const triggerPaths = triggerBase === mergeBase ? prPaths : changedPaths(triggerBase, head);
  return { base, head, mergeBase, triggerBase, triggerPaths, prPaths };
}

function changedPaths(from, to) {
  // Report both paths when a file moves between runtimes.
  return run("git", ["diff", "--no-renames", "--name-only", "-z", from, to, "--"])
    .split("\0").filter(Boolean);
}

function api(path, args = [], payload) {
  const input = payload === undefined ? [] : ["--input", "-"];
  return JSON.parse(run("gh", ["api", path, ...args, ...input], JSON.stringify(payload)));
}

function reviewContext(repo, pr) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || !/^[1-9]\d*$/.test(pr ?? "")) {
    throw new Error("OWNER/REPO와 PR 번호가 필요합니다.");
  }
  const pull = `repos/${repo}/pulls/${pr}`;
  const endpoint = `${pull}/reviews`;
  const login = api("user").login;
  if (!login) throw new Error("GitHub 리뷰 작성 계정을 확인할 수 없습니다.");
  const owned = review => review.user?.login === login && review.state === "COMMENTED" &&
    review.body?.startsWith(marker);
  const list = () => api(endpoint, ["--paginate", "--slurp"]).flat().filter(owned);
  return { pull, endpoint, owned, list };
}

function assertCurrent(pull, base, head) {
  if (!/^[0-9a-f]{40}$/.test(base ?? "") || !/^[0-9a-f]{40}$/.test(head ?? "")) {
    throw new Error("검증에 사용한 전체 base 및 HEAD SHA가 필요합니다.");
  }
  const pr = api(pull);
  if (pr.state !== "open" || pr.base.sha !== base || pr.head.sha !== head) {
    throw new Error("열린 PR의 base 또는 HEAD가 검증 시점과 다릅니다.");
  }
  return pr;
}

function assertStorageBranch(repo, pr, base) {
  const path = ".agent/guardrails/protected-branches";
  const rules = run("git", ["ls-tree", base, "--", path])
    ? run("git", ["show", `${base}:${path}`]).split(/\r?\n/)
    : [];
  const protectedBranch = rules.map(line => line.trim()).filter(line => line && !line.startsWith("#"))
    .some(rule => {
      const pattern = rule.split("*").map(part => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*");
      return new RegExp(`^${pattern}$`).test(screenshotBranch);
    });
  if (protectedBranch || pr.base.ref === screenshotBranch ||
      (pr.head.ref === screenshotBranch && pr.head.repo?.full_name.toLowerCase() === repo.toLowerCase()) ||
      api(`repos/${repo}`).default_branch === screenshotBranch) {
    throw new Error("스크린샷 브랜치가 보호 브랜치 또는 작업 중인 코드 브랜치입니다.");
  }
}

function store(repo, pr, base, head, ...files) {
  if (!files.length) throw new Error("검토한 PNG 파일을 하나 이상 지정하세요.");
  const captures = files.map(file => {
    const name = basename(file, ".png");
    const content = readFileSync(file);
    if (!/^[A-Za-z0-9_-]+\.png$/.test(basename(file)) ||
        !content.subarray(0, pngSignature.length).equals(pngSignature)) {
      throw new Error(`캡처 파일의 PNG 형식과 파일명을 확인하세요. ${file}`);
    }
    return { file, name, content };
  });

  const { pull, list } = reviewContext(repo, pr);
  const current = assertCurrent(pull, base, head);
  assertStorageBranch(repo, current, base);
  const git = `repos/${repo}/git`;
  const ref = `heads/${screenshotBranch}`;
  const getTip = () => api(`${git}/matching-refs/${ref}`)
    .find(item => item.ref === `refs/${ref}`)?.object.sha;
  const checkMissingBranch = tip => {
    if (!tip && list().some(review => review.commit_id === head)) {
      throw new Error("이미 리뷰한 커밋의 삭제된 스크린샷 브랜치는 복구하지 않습니다.");
    }
  };

  let tip = getTip();
  checkMissingBranch(tip);
  const images = captures.map(({ file, name, content }) => {
    const blob = api(`${git}/blobs`, ["--method", "POST"], {
      encoding: "base64", content: content.toString("base64"),
    });
    const path = `pr-${pr}/${head}/${name}-${blob.sha}.png`;
    return { file, path, sha: blob.sha, url: `../blob/${screenshotBranch}/${path}?raw=true` };
  });
  const tree = [...new Map(images.map(({ path, sha }) => [
    path, { path, sha, mode: "100644", type: "blob" },
  ])).values()];

  for (let attempt = 0; attempt < 3; attempt += 1) {
    assertCurrent(pull, base, head);
    const baseTree = tip && api(`${git}/commits/${tip}`).tree.sha;
    const nextTree = api(`${git}/trees`, ["--method", "POST"], { base_tree: baseTree, tree }).sha;
    if (nextTree === baseTree) return { branch: screenshotBranch, images };
    const sha = api(`${git}/commits`, ["--method", "POST"], {
      message: `PR #${pr} screenshots for ${head}`,
      tree: nextTree,
      parents: tip ? [tip] : [],
    }).sha;
    assertCurrent(pull, base, head);
    try {
      if (tip) {
        api(`${git}/refs/${ref}`, ["--method", "PATCH"], { sha, force: false });
      } else {
        api(`${git}/refs`, ["--method", "POST"], { ref: `refs/${ref}`, sha });
      }
      return { branch: screenshotBranch, images };
    } catch (error) {
      const updatedTip = getTip();
      if (updatedTip === tip || attempt === 2) throw error;
      checkMissingBranch(updatedTip);
      tip = updatedTip;
    }
  }
}

function originalBody(review) {
  const body = review.body.slice(marker.length).trimEnd();
  if (!archive.test(body)) return body;
  const contentStart = body.indexOf("</summary>\n\n");
  if (contentStart === -1 || !body.endsWith(detailsEnd)) {
    throw new Error(`이전 리뷰 ${review.id}의 접힌 본문을 읽을 수 없습니다.`);
  }
  return body.slice(contentStart + "</summary>\n\n".length, -detailsEnd.length);
}

function publish(repo, pr, base, head, file) {
  if (!file) throw new Error("리뷰 Markdown 파일이 필요합니다.");
  const body = readFileSync(file, "utf8").trim();
  if (!body || body.startsWith(marker.trimEnd()) || archive.test(`${body}\n`)) {
    throw new Error("리뷰 본문을 확인하세요. 자동화 표식은 도구가 추가합니다.");
  }
  const { pull, endpoint, owned, list } = reviewContext(repo, pr);
  assertCurrent(pull, base, head);
  const existing = list().find(review => review.commit_id === head &&
    review.body.trimEnd() === marker + body);
  const id = existing?.id ?? api(endpoint, ["--method", "POST"], {
    event: "COMMENT", commit_id: head, body: marker + body,
  }).id;
  const posted = api(`${endpoint}/${id}`);
  if (!owned(posted) || posted.commit_id !== head || posted.body.trimEnd() !== marker + body ||
      !posted.html_url) {
    throw new Error("GitHub에 게시된 Comment Review를 확인할 수 없습니다.");
  }
  assertCurrent(pull, base, head);
  return { id: posted.id, url: posted.html_url };
}

function supersede(repo, pr, base, head, id) {
  if (!/^[1-9]\d*$/.test(id ?? "")) throw new Error("최신 리뷰 ID가 필요합니다.");
  const { pull, endpoint, owned, list } = reviewContext(repo, pr);
  assertCurrent(pull, base, head);
  const latest = api(`${endpoint}/${id}`);
  const reviews = list();
  if (!owned(latest) || latest.commit_id !== head || !latest.html_url ||
      archive.test(latest.body.slice(marker.length)) || reviews.some(review => review.id > latest.id)) {
    throw new Error("현재 HEAD에 게시된 최신 자동화 리뷰를 확인할 수 없습니다.");
  }
  const updated = [];
  for (const review of reviews.filter(review => review.id < latest.id)) {
    const body = marker + `<!-- pr-ui-review:superseded-by:${latest.id} -->\n` +
      `[최신 UI 검증 리뷰](${latest.html_url})\n\n` +
      "<details>\n<summary>이전 UI 검증 결과</summary>\n\n" +
      originalBody(review) + detailsEnd;
    if (body === review.body.trimEnd()) continue;
    assertCurrent(pull, base, head);
    api(`${endpoint}/${review.id}`, ["--method", "PUT"], { body });
    updated.push(review.id);
  }
  return { updated };
}

const [action, ...args] = process.argv.slice(2);
try {
  let result;
  switch (action) {
    case "scope":
      result = scope(...args);
      break;
    case "history":
      result = reviewContext(...args).list().map(review => ({
        id: review.id, commit: review.commit_id, url: review.html_url, body: originalBody(review),
      }));
      break;
    case "store":
      result = store(...args);
      break;
    case "publish":
      result = publish(...args);
      break;
    case "supersede":
      result = supersede(...args);
      break;
    default:
      throw new Error(
        "scope BASE HEAD [BEFORE_PUSH]\n" +
        "history OWNER/REPO PR\n" +
        "store OWNER/REPO PR BASE HEAD PNG_FILE...\n" +
        "publish OWNER/REPO PR BASE HEAD BODY_FILE\n" +
        "supersede OWNER/REPO PR BASE HEAD REVIEW_ID",
      );
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
