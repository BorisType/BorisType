---
"@boristype/bt-ir": patch
"@boristype/bt-cli": patch
---

Report error BT90019 on the second declaration in a classic `for` initializer. Previous versions silently omitted all declarations after the first, including their side effects. BorisType now skips code generation for the affected file.

Keep the compiler diagnostic visible on a clean build by skipping executable metadata on failure. Watch callbacks include compiler diagnostics.
