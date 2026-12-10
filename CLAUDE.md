# Notes for Claude

## Commits and branches

- **Author every commit as the repo owner, Dhiren Purasinghe**, never as
  "Claude". Before committing, set the local git identity to the same name and
  email as Dhiren's existing commits (`git log --format='%an <%ae>'` shows
  them), e.g. `git config user.name …` / `git config user.email …`.
- **Keep Claude as co-author**: end every commit message with a
  `Co-Authored-By: Claude …` trailer.
- **Push straight to `main`.** No pull requests and no `claude/…` working
  branches unless Dhiren asks for one. Fetch first and put new commits on top
  of the latest `origin/main` — a GitHub Action pushes article backups there
  regularly — and never force-push.
