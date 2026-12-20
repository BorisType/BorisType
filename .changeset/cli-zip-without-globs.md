---
"@boristype/bt-cli": patch
---

Remove the vulnerable minimatch 10 dependency from `btc artifact`. The CLI now streams the contents of `dist/` into `artifact/main.zip` with yazl. Nested links to their own directory retain the target `.` in the archive.
