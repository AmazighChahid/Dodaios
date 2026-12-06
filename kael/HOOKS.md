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
| `dodaios/ui/web/frontend/src/views/HomeView.tsx` (import) | `// kael-hook: topics` | `@/kael/topics/TopicsBar` | Topic branches: brings the cards/branch header in |
| `dodaios/ui/web/frontend/src/views/HomeView.tsx` (first child of the chat-collapse wrapper) | `{/* kael-hook: topics */}` | `<TopicsBar enabled={ownConversation} />` | Topic branches: one card per topic over the main conversation; in a branch, its header with the one tap back |
| `dodaios/ui/web/frontend/src/components/agentchat/AgentTimeline.tsx` (import) | `// kael-hook: topics` | `@/kael/topics/TopicNotice` | Topic branches: brings the notice renderer in (it also adds its kinds to `OWN_NOTICE_KINDS` at load, so they never fold into a background line) |
| `dodaios/ui/web/frontend/src/components/agentchat/AgentTimeline.tsx` (notice branch of `renderItem`, after `call_recap`) | `// kael-hook: topics` | `<TopicNotice item={item} />` | Topic branches: a routed message as the person's bubble with its movable branch label; the one-tap "topic X or a new subject?" card; "moved to" line in a branch |
| `dodaios/ui/web/frontend/src/views/ClisHubView.tsx` (outer row, section nav) | `max-md:` classes (no marker: a class list) | none | Phone layout: the section list stacks above the page instead of taking 200 px beside it |
| `dodaios/ui/web/frontend/src/views/SkillsView.tsx` (file tree row) | `max-md:` classes (no marker: a class list) | none | Phone layout: the file tree stacks above the file instead of taking 224 px beside it |
| `dodaios/ui/web/frontend/src/components/agentic/threads/threadTreeParts.tsx` (`StatusMark`, import and two returns) | `// kael-hook: status-dot` | `<StatusDot>` | Conversation marks: orange dot while a thread works, green dot when it finished and is unread (was a grey spinner and an accent dot) |
| `dodaios/ui/web/frontend/src/components/agentic/threads/ThreadTree.tsx` (import, team row, folded project row) | `// kael-hook: status-dot` | `<StatusDot>` | Conversation marks: the same orange dot for a running team and for a folded project with running threads |
| `dodaios/ui/web/frontend/src/components/layout/AssistantRow.tsx` (import, `mark`) | `// kael-hook: status-dot` | `<StatusDot>` | Conversation marks: the assistant's row uses the same two dots |
| `dodaios/ui/web/frontend/src/components/society/agentSection.css` (`.as-status` working and unread) | `--kael-working` / `--kael-unread` (CSS has no hook comment) | none | Conversation marks: the agent roster's working dot is orange and its unread dot green, with the dots' colours as fallback |
| `dodaios/ui/web/frontend/src/views/settings/AppSettingsGroup.tsx` (import) | `// kael-hook: restart` | `@/kael/restart/RestartRow` | Restart: brings the Settings row in |
| `dodaios/ui/web/frontend/src/views/settings/AppSettingsGroup.tsx` (app card, after `AutostartRow`) | `{/* kael-hook: restart */}` | `<RestartRow />` | Restart: a two-tap "Restart" row in Settings, so the app can always be restarted after a manual install (upstream only shows one during an update) |
| `dodaios/ui/web/frontend/src/i18n/locales/en.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*`, `kael.topics.*` strings | Agent map, kill switch, chat collapse and topic branch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/de.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*`, `kael.topics.*` strings | Agent map, kill switch, chat collapse and topic branch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/es.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*`, `kael.topics.*` strings | Agent map, kill switch, chat collapse and topic branch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/pt.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*`, `kael.topics.*` strings | Agent map, kill switch, chat collapse and topic branch texts |
| `dodaios/ui/web/frontend/src/i18n/locales/zh.json` (last key) | `"kael"` key (JSON has no comments) | `kael.agent_map.*`, `kael.kill_all.*`, `kael.chat_collapse.*`, `kael.topics.*` strings | Agent map, kill switch, chat collapse and topic branch texts |
