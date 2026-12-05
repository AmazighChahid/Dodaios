# Kael layer (fork AmazighChahid/Dodaios)

Personal changes to Dodaios live in this folder, so upstream updates merge without
conflicts. The root `AGENTS.md` still applies; this file adds the fork rules.

## Branches

- `main` mirrors `Dodaios/Dodaios` main. Never commit on it.
- `kael` = `main` + this folder + the hooks listed in `HOOKS.md`. While `HOOKS.md`
  lists no hook, the app runs the PyPI release plus `pip install ./kael`; from the
  first hook on, it runs a build of `kael` (frontend `npm run build`, then install).
- `kael` is the fork's only development branch: every change is committed on it
  directly, no topic branches. Keep each commit to one change, so it can be reverted alone.

Upstream update (no rebase: `kael` is published):

```bash
git fetch upstream && git push origin upstream/main:main
git switch kael && git merge upstream/main
python -m pytest kael/tests            # every patch still fits the new upstream code
```

## Where a change goes (first that fits)

1. **Config or data** (`config/*.toml`, `SOUL.md`, prompts): not code, not here.
2. **Patch** in `kael/src/dodaios_kael/patches/<name>.py`, registered in
   `patches/__init__.py`: runs right after its upstream module loads, touches no
   upstream file. Use it for constants, lists, a method wrapped around the shipped one.
3. **Plugin** in `kael/src/dodaios_kael/` declared through a Dodaios entry point
   (`jarvis.tool`, `jarvis.realtime`, ... in `kael/pyproject.toml`).
4. **New files** the upstream build must see (frontend, routes): under a `kael/`
   subfolder of their natural place, e.g. `dodaios/ui/web/frontend/src/kael/agentmap/`,
   `dodaios/kael/`. Never mixed into upstream folders.
5. **Hook in an upstream file**, last resort: the smallest edit that calls into Kael
   code (an import, a registration, a route include, a component slot). Each hook line
   ends with `# kael-hook: <topic>` (`{/* kael-hook: <topic> */}` in TSX) and gets a
   row in `kael/HOOKS.md`. No logic in a hook.

`git diff upstream/main...kael -- . ':!kael' ':!**/kael/**'` must show only hooks.

## Rules

- Code, comments and commits in English, like upstream; locale strings in the
  locale catalogs under a `kael.` key prefix.
- A patch tolerates upstream drift: it fails loudly in the log and leaves the module
  as shipped (`boot.py`), and has a test in `kael/tests/`.
- `DODAIOS_KAEL_DISABLE=1` starts Dodaios with no patch, to tell a Kael bug from an
  upstream one.
- Install into the app venv with `pip install ./kael` (not editable: the `.pth`
  must land in site-packages). Reinstall after each change.
