# Notes for Claude

## Commits and branches

- **Author every commit as the repo owner, Dhiren Purasinghe**, but leave the
  *committer* as the session's own identity (Claude). Cloud sessions sign
  commits with Claude's key, and GitHub only marks a signed commit "Verified"
  when the key belongs to the committer — so author = Dhiren, committer =
  Claude shows as Dhiren's commit with a Verified badge, while making Dhiren
  the committer too shows "Unverified". Don't change `git config user.*`;
  pass the author per commit with the same name and email as Dhiren's existing
  commits (`git log --format='%an <%ae>'` shows them):
  `git commit --author="Dhiren Purasinghe <…>"`.
- **Keep Claude as co-author**: end every commit message with a
  `Co-Authored-By: Claude …` trailer.
- **Push straight to `main`.** No pull requests and no `claude/…` working
  branches unless Dhiren asks for one. Fetch first and put new commits on top
  of the latest `origin/main` — a GitHub Action pushes article backups there
  regularly — and never force-push.
