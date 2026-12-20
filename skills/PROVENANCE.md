# Provenance

Vendored 2026-12-20 by the maintainer's order: this set is part of
the project (AGENTS.md, section "The project's skill set"), not an
external extra. Licences were verified against each source
repository at vendoring time, and each source is pinned at its
newest current revision.

| Skills | Source | Revision | Licence |
|---|---|---|---|
| shadcn | https://github.com/shadcn-ui/ui | b37b8de86abf8da35698ac8a0249118959330ed6 | MIT (LICENSE.shadcn-ui) |
| vitest, vite | https://github.com/antfu/skills | 33347c73b1227a4e15ee653fc4d617ac2e820b86 | MIT (LICENSE.antfu-skills) |
| react, tailwindcss, tauri | https://github.com/hairyf/skills | ffa1f904012f48f5bdf34ebb692daa09c778d47f | MIT (LICENSE.hairyf-skills) |
| capacitor-expert | https://github.com/capawesome-team/skills | 532e06cad697c7c0cc495424f27a1be7ce6c72f9 | MIT (LICENSE.capawesome-skills) |
| typescript-advanced-types, wcag-audit-patterns, uv-package-manager, rust-async-patterns | https://github.com/wshobson/agents | ec7a90c03fcb6a453bf79e14de611b23d04c1c53 | MIT (LICENSE.wshobson-agents) |

Notes on what is deliberately not in this set:

- The canonical React skill (vercel-labs/agent-skills,
  `react-best-practices`) is excluded because its repository
  publishes no verifiable licence as of this date; it is the first
  candidate to re-vendor if it becomes licensed. The `react` skill
  above (generated from the official react.dev documentation)
  covers the React core in the meantime.
- `react-state-management` (wshobson/agents) is excluded: it
  teaches Redux Toolkit, Zustand, Jotai and React Query, none of
  which this project uses — state here is hooks and context over
  the database bridge.
- For Rust, the large general rulebooks listed on skills.sh
  (leonardomso/rust-skills, full-stack-skills/rust-skills) were
  considered and left out as disproportionate to this codebase's
  Rust side; the set takes only the Tokio/async patterns that
  the desktop hub in `frontend/src-tauri` actually exercises
  (`rust-async-patterns`).

Update by re-vendoring from upstream and bumping the revision here;
do not edit a vendored skill in place — local adaptations belong in
AGENTS.md or in a project-owned skill under a different name.
