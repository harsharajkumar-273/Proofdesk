# Proofdesk demo book

A small PreTeXt book that Proofdesk shows at `/demo`. It is deliberately short
so it builds in seconds, and it uses the features an author meets first:
`xi:include`, definitions, theorems with proofs, lists, a figure with alt text,
cross-references and an exercise with a hint and a solution.

Build it yourself with the PreTeXt CLI:

```
pip install -r requirements.txt
pretext build web
pretext view web
```

Proofdesk builds the first `html` target in `project.ptx`.
