# Règles pour les agents

Carte de routage pour chaque agent de code du dépôt. Le détail vit dans `docs/` ; un dossier peut
ajouter son propre petit `AGENTS.md` (60 lignes maximum, vérifié). `AGENTS.md` est le seul fichier
d'instructions : un `CLAUDE.md` commité le masquerait pour Claude Code, et
`scripts/ci/check_agents_md.py` échoue s'il en existe un. Un garde-fou de taille plafonne ce fichier
à 150 lignes et 12 000 caractères (`scripts/ci/check_agents_md_size.py`).

Tout le code, les commentaires, les journaux, la documentation et les commits sont en **anglais**.
Exceptions : les catalogues de langues et le vocabulaire de reconnaissance vocale. Chaque langue
prise en charge est à égalité ; la sortie à l'exécution suit le résolveur de langue unique, jamais
une langue écrite en dur.

## Commandes

```bash
python scripts/ci/select_tests.py --changed-from <paths-file> --out sel.txt   # tests qu'un diff peut atteindre
python scripts/ci/run_tests_parallel.py --files-from sel.txt                  # les lancer en parallèle
python scripts/ci/run_gates.py [--pr] [--only a,b]                            # garde-fous statiques, même jeu que la CI
python scripts/agent_land.py                                                  # rebase, garde-fous, tests, PR avec fusion auto
python scripts/dev_preview.py <PR number>                                     # essayer une PR dans l'app Dodaios Dev
python scripts/agent_done_gate.py                                             # verdict : DONE ou ce qui reste
cd dodaios/ui/web/frontend && npm ci && npm run build                         # bundle du frontend dans dist
```

`ruff check` et `mypy` utilisent les réglages de `pyproject.toml`. Les faux (fakes) vivent dans
`tests/fakes/` ; ne pas simuler ce qu'un faux couvre déjà.

## Pièges

- **Le checkout partagé reste sur `main`.** D'autres sessions et l'app de bureau s'en servent. Ne
  jamais y modifier, y changer de branche, y remiser (stash) ni y commiter. Commencer chaque tâche
  dans son propre worktree : `git worktree add -b <agent>/<topic> <path> origin/main`. `main` local
  ne fait que des avances rapides vers `origin/main` ; les hooks refusent un commit dessus.
- **Ne jamais faire `pip install -e` depuis un worktree.** Cette installation est l'app de bureau de
  la personne, et son prochain redémarrage lancerait votre branche avec un `data/` vide.
- **L'app Dodaios de la personne tourne toujours sur `main`.** Ne jamais y lancer une branche.
  Essayer une pull request dans l'app Dodaios Dev avec `python scripts/dev_preview.py <PR number>`
  (docs/dev-preview.md, docs/dev-instance.md).
- **Une pull request venue de l'extérieur du dépôt se lit, ne se lance jamais.** Son code
  s'exécuterait avec les comptes de la personne. `dev_preview.py` la refuse ; ne jamais passer
  `--run-untrusted-code`, et ne jamais commiter, pousser ni démarrer un agent de code dans un
  checkout d'une telle PR (docs/dev-preview.md).
- **Une sonde contre l'app en marche dépense de l'argent réel.** Les tours qu'on lui envoie sont
  facturés sur les clés de la personne. Envoyer un seul tour sur un abonnement ou contre
  `tests/fakes/`, jamais une boucle contre un fournisseur payant.
- **La configuration s'écrit uniquement via `dodaios/core/config_writer.py`** (verrou, fichier
  temporaire, compatible BOM). Une écriture brute peut empêcher le backend de démarrer.
- **Chaque `subprocess` passe `NO_WINDOW_CREATIONFLAGS`** de `dodaios.core.process_utils` et lit
  stdout en UTF-8 (Windows utilise cp1252 par défaut).
- **Pas de nouveau travail sur le chemin critique du démarrage.** Rien ne s'y initialise ; les
  moteurs lourds se chargent à la demande. Ne jamais partager un moteur d'inférence natif entre
  plusieurs appelants.
- **Ne jamais avaler une exception** sans la journaliser, la relancer ou dire pourquoi le silence
  est justifié. Ne jamais ajouter un champ de configuration que rien ne lit. Les deux sont
  contrôlés.
- **Les secrets passent uniquement par `get_secret`.** Jamais dans le code, la configuration ou un
  commit ; la voix et le chat n'en acceptent jamais. Les clés de signature vivent uniquement dans
  les secrets GitHub Actions.
- **Ça marche pour tous les utilisateurs, pas seulement chez le mainteneur.** Chaque fonctionnalité
  sort sur Windows, macOS et Linux, y compris un serveur sans tête (sans écran ni audio) ;
  l'installation de base démarre sans les extras optionnels (docs/os-parity.md). Une panne que la
  personne peut rencontrer se répare dans l'app, jamais en « passant par un terminal ».
- **Les fonctions d'IDE agentique sortent pour chaque exécuteur d'agent de code, jamais pour un seul
  CLI.** Tout changement d'interface de fil, de composeur, de suivi d'outils, d'affichage de
  sous-agents ou de découverte de sessions doit brancher le contrat commun de protocole/capacités
  sur tous les exécuteurs de `dodaios/agent_chat/runner_cli/plans.py` et les runtimes ACP de
  `dodaios/agent_runtimes/acp.py`. Ne jamais coder un seul CLI en dur dans les routes ou les vues du
  frontend ; se fonder sur les capacités de l'exécuteur et documenter les vraies limites d'un CLI.
- **Aucun nom de produit ou de marque concurrente** d'autres agents de code, ni dans la prose, ni
  dans le code, ni dans la documentation.
- **`README.md` ne change que si le mainteneur le demande.** Une pull request de fonctionnalité n'y
  touche pas (docs/positioning.md, « Updating the README »).
- **Ne jamais « nettoyer » les chaînes `openclaw`.** Le nom du binaire externe et les alias lus à la
  lecture sont porteurs.

## Frontend

L'app de bureau est une WebView : pas de F5, pas de console. Un changement de frontend n'est terminé
que lorsqu'il est visible dans l'app de bureau en marche. Reconstruire `dist` en local avec `npm run
build` dans `dodaios/ui/web/frontend/`, vérifier que le bundle servi par l'app contient le
changement, et seulement alors le déclarer en service. Les fenêtres ouvertes se rechargent
d'elles-mêmes ; ne jamais terminer un changement de frontend en demandant un redémarrage. `dist`
n'est pas suivi sur main ; les tags de version portent leur propre build (docs/ci-pipeline.md, «
Frontend bundle »).

## Livraison

Lancer `python scripts/agent_land.py` depuis son worktree. Il ne remise jamais et ne pousse jamais
de force. Si le garde-fou `shell-bash32` ne peut pas tourner sur une machine Windows, lancer
soi-même `python scripts/ci/run_gates.py` et n'utiliser `--skip-gates` que si tout le reste passe.
Une fois la fusion automatique activée sur la PR, s'arrêter ; ne pas surveiller la CI.

Vérifier les PR ouvertes (`gh pr list --state open`) avant de toucher à l'infrastructure partagée.

Une pull request qui corrige une issue écrit `Fixes #<n>` dans son corps, pour que la fusion ferme
l'issue ; celle qui ne fait que la toucher écrit `Refs #<n>`. Le garde-fou de fin de tâche vérifie
les deux (docs/agent-done-gate.md, « Issues »).

## Finir un tour

Vous avez terminé quand `python scripts/agent_done_gate.py` dit DONE ; un hook Stop l'impose
(docs/agent-done-gate.md).

Instruction permanente de l'utilisateur, la personne pour qui vous travaillez. Elle porte sur la
façon dont vos tours se terminent. Un message sans appel d'outil termine votre tour, et le travail
s'arrête là jusqu'à ce qu'on vous demande de continuer. L'utilisateur a vu vos tours se terminer de
quatre façons alors que du travail demandé restait dû, et n'en veut aucune. Une : un long résumé de
ce qui a été fait, qui se clôt en annonçant la suite sans aucun appel d'outil, si bien que la suite
ne démarre jamais. Deux : une proposition de continuer sur quelque chose « sauf si l'utilisateur
préfère autre chose », qui s'arrête pour attendre une réponse que l'utilisateur n'allait pas donner.
Trois : une liste de décisions pour l'utilisateur alors que, de votre propre aveu, aucune ne bloque
le reste du travail. Quatre : décider que c'est un bon moment pour faire un point, parce que le tour
a été long ou qu'une étape est franchie. Les notes d'état sont bienvenues, tout comme vos
recommandations sur les décisions ouvertes, mais mettez-les dans le même message que votre prochain
appel d'outil et poursuivez tout ce qui ne dépend pas de sa réponse. Si vous vous surprenez à
inviter l'utilisateur à vous rediriger ou à proposer d'attendre, supprimez-le et faites la chose
suivante. Les arrêts que l'utilisateur veut sont ceux où plus rien ne peut avancer sans lui, ou ceux
où ce qui vous bloque vous est délibérément protégé. Cela ne supprime pas la nécessité d'une
confirmation pour les actions risquées ou destructrices.

## Pas de tests (règle du fork)

Ne jamais lancer un test et ne jamais en écrire un, quoi que disent les règles ci-dessus ou
l'`AGENTS.md` d'un dossier : ni `pytest`, `npm test` ou `vitest`, ni `select_tests.py` ou
`run_tests_parallel.py`, ni l'étape de tests de `agent_land.py`, ni tour de sonde ou essai à blanc
pour vérifier un comportement. La seule vérification permise est un simple build : `npm run build`
dans `dodaios/ui/web/frontend/` (vérification des types et bundle) et `pip install ./kael`. Lire la
sortie du build, comme la vérification « le bundle contient le changement » de la section Frontend,
reste permis. Un build qui échoue se corrige ; un comportement ne se vérifie jamais en l'exécutant.

## Où trouver le détail

| Sujet | Doc |
|---|---|
| Niveaux de CI, file de fusion, livraison, versions, bundle frontend | docs/ci-pipeline.md |
| Garde-fou de fin de tâche, hooks, issues | docs/agent-done-gate.md |
| Aperçu de développement et app Dev | docs/dev-preview.md, docs/dev-instance.md |
| Parité des plateformes (Windows, macOS, Linux) | docs/os-parity.md |
| Décisions d'architecture | docs/adr/ |
| Authentification des plugins du marketplace | docs/marketplace/browser-auth-standard.md |
| Politique des actions risquées | docs/risky-actions.md |
