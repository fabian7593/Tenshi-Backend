#!/usr/bin/env node
/*
    check-dco.js: every commit of a pull request carries a "Signed-off-by: Name <email>" line (git commit -s), which is the
    Developer Certificate of Origin of CONTRIBUTING.md. It only runs git: no service and no account.

        node .github/scripts/check-dco.js <base-sha> <head-sha>

    Merge commits are not checked (they are made by GitHub or by the maintainer), and neither are the commits of a bot.
    It prints the commits without the line and how to fix them, and exits with 1 when there is one.
*/
const { execFileSync } = require("child_process");

/** The line of the sign-off: a name and an address between < >. */
const SIGN_OFF = /^Signed-off-by: .+ <[^<>\s]+@[^<>\s]+>\s*$/m;

/** The commits of [commits] ({ sha, subject, body, parents, author }) that need a sign-off and do not have one. */
function findUnsigned(commits) {
    return commits.filter(commit => commit.parents.length < 2 && !/\[bot\]/.test(commit.author) && !SIGN_OFF.test(commit.body));
}

/** The commits of base..head, read with git. */
function readCommits(base, head) {
    const separator = "\u001e";
    const fields = "\u001f";
    const text = execFileSync("git", ["log", `--format=%H${fields}%an${fields}%P${fields}%s${fields}%B${separator}`, `${base}..${head}`], { encoding: "utf8" });
    return text.split(separator).map(chunk => chunk.trim()).filter(Boolean).map(chunk => {
        const [sha, author, parents, subject, body] = chunk.split(fields);
        return { sha, author, parents: parents.split(" ").filter(Boolean), subject, body: body || "" };
    });
}

function main(args) {
    const [base, head] = args;
    if (!base || !head) {
        console.error("usage: node .github/scripts/check-dco.js <base-sha> <head-sha>");
        return 2;
    }
    const unsigned = findUnsigned(readCommits(base, head));
    if (unsigned.length === 0) {
        console.log("Every commit has a Signed-off-by line.");
        return 0;
    }
    console.log(`${unsigned.length} commit(s) without a Signed-off-by line:`);
    unsigned.forEach(commit => console.log(`  ${commit.sha.slice(0, 10)} ${commit.subject}`));
    console.log("\nSign them off with:  git rebase --signoff <base-branch>  and  git push --force-with-lease");
    console.log("(the last commit only: git commit --amend --signoff). See the DCO in CONTRIBUTING.md.");
    return 1;
}

module.exports = { SIGN_OFF, findUnsigned, readCommits };

if (require.main === module) {
    process.exit(main(process.argv.slice(2)));
}
