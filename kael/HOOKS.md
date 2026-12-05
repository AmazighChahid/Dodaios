# Hooks in upstream files

Every edit of a file outside `kael/` folders. Keep this list exact: it is what a merge
from upstream can conflict on.

| File | Line marker | Calls | Why |
|---|---|---|---|
| `dodaios/ui/web/frontend/src/components/agentchat/AgentComposer.tsx` (import) | `// kael-hook: agent-map` | `@/kael/agentmap/AgentMapSlot` | Agent map: brings the slot component in |
| `dodaios/ui/web/frontend/src/components/agentchat/AgentComposer.tsx` (assistant composer row, after the effort picker) | `{/* kael-hook: agent-map */}` | `<AgentMapSlot />` | Agent map: "● N agents" chip next to the model picker of the assistant chat |
| `dodaios/ui/web/frontend/src/i18n/locales/en.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*` strings | Agent map and kill switch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/de.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*` strings | Agent map and kill switch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/es.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*` strings | Agent map and kill switch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/pt.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*` strings | Agent map and kill switch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/zh.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*` strings | Agent map and kill switch texts |
