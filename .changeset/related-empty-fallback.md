---
'@swissspidy/hunch': patch
---

`<hunch-related>` keeps its server-rendered fallback slots when `related()` returns no items (for example, a newly published post that is not in the catalog yet), instead of hiding every slot.
