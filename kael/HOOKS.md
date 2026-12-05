# Hooks in upstream files

Every edit of a file outside `kael/` folders. Keep this list exact: it is what a merge
from upstream can conflict on.

| File | Line marker | Calls | Why |
|---|---|---|---|
| `dodaios/ui/web/frontend/src/components/agentchat/AgentComposer.tsx` (import) | `// kael-hook: agent-map` | `@/kael/agentmap/AgentMapSlot` | Agent map: brings the slot component in |
| `dodaios/ui/web/frontend/src/components/agentchat/AgentComposer.tsx` (assistant composer row, after the effort picker) | `{/* kael-hook: agent-map */}` | `<AgentMapSlot />` | Agent map: "● N agents" chip next to the model picker of the assistant chat |
| `dodaios/ui/web/frontend/src/views/HomeView.tsx` (import) | `// kael-hook: chat-collapse` | `@/kael/chatcollapse/ChatCollapse` | Chat collapse: brings the wrapper in |
| `dodaios/ui/web/frontend/src/views/HomeView.tsx` (around the conversation column) | `{/* kael-hook: chat-collapse */}` | `<ChatCollapse enabled={ownConversation}>` | Chat collapse: folds the main conversation down to a bar, without unmounting it |
| `dodaios/ui/web/frontend/src/App.tsx` (import) | `// kael-hook: phone-drawer` | `@/kael/phone/PhoneSidebar` | Phone layout: brings the drawer wrapper in (the `Sidebar` named import is dropped, it is only used by the wrapper) |
| `dodaios/ui/web/frontend/src/App.tsx` (shell, where the sidebar and its seam stand) | `// kael-hook: phone-drawer` | `<PhoneSidebar seam={<PaneResizer/>}>` | Phone layout: below 768 px the sidebar is a drawer opened by the caption's sidebar button; wider, it draws the sidebar and the seam as shipped |
| `dodaios/ui/web/frontend/src/App.tsx` (import) | `// kael-hook: chat-deeplink` | `@/kael/deeplink/useChatDeepLink` | Chat deep link: brings the hook in |
| `dodaios/ui/web/frontend/src/App.tsx` (shell, after `useSectionUrlMemory()`) | `// kael-hook: chat-deeplink` | `useChatDeepLink()` | Chat deep link: `?agent=<id>` opens that agent's chat on the front page (target of an ntfy note's tap) |
| `dodaios/ui/web/frontend/src/views/ClisHubView.tsx` (outer row, section nav) | `max-md:` classes (no marker: a class list) | none | Phone layout: the section list stacks above the page instead of taking 200 px beside it |
| `dodaios/ui/web/frontend/src/views/SkillsView.tsx` (file tree row) | `max-md:` classes (no marker: a class list) | none | Phone layout: the file tree stacks above the file instead of taking 224 px beside it |
| `dodaios/ui/web/frontend/src/i18n/locales/en.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*` strings | Agent map, kill switch and chat collapse texts |
| `dodaios/ui/web/frontend/src/i18n/locales/de.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*` strings | Agent map, kill switch and chat collapse texts |
| `dodaios/ui/web/frontend/src/i18n/locales/es.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*` strings | Agent map, kill switch and chat collapse texts |
| `dodaios/ui/web/frontend/src/i18n/locales/pt.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*` strings | Agent map, kill switch and chat collapse texts |
| `dodaios/ui/web/frontend/src/i18n/locales/zh.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*` strings | Agent map, kill switch and chat collapse texts |
