# Couche Kael (fork AmazighChahid/Dodaios)

Les changements personnels de Dodaios vivent dans ce dossier, pour que les mises à jour de l'amont
fusionnent sans conflit. L'`AGENTS.md` racine s'applique toujours ; ce fichier ajoute les règles du
fork.

## Branches

- `main` reflète le main de `Dodaios/Dodaios`. Ne jamais y commiter.
- `kael` = `main` + ce dossier + les hooks listés dans `HOOKS.md`. Tant que `HOOKS.md` ne liste
  aucun hook, l'app tourne sur la version PyPI plus `pip install ./kael` ; à partir du premier hook,
  elle tourne sur un build de `kael` (frontend `npm run build`, puis installation).
- `kael` est la seule branche de développement du fork : chaque changement y est commité
  directement, sans branche de sujet. Un commit = un changement, pour pouvoir l'annuler seul.

Mise à jour depuis l'amont (pas de rebase : `kael` est publiée) :

```bash
git fetch upstream && git push origin upstream/main:main
git switch kael && git merge upstream/main
cd dodaios/ui/web/frontend && npm run build    # l'arbre fusionné se construit toujours ; pas de tests (AGENTS.md racine)
```

## Où va un changement (le premier qui convient)

1. **Configuration ou données** (`config/*.toml`, `SOUL.md`, prompts) : ce n'est pas du code, pas
   ici.
2. **Patch** dans `kael/src/dodaios_kael/patches/<name>.py`, enregistré dans `patches/__init__.py` :
   s'exécute juste après le chargement de son module amont, ne touche aucun fichier amont. À
   utiliser pour des constantes, des listes, une méthode enveloppant celle livrée.
3. **Plugin** dans `kael/src/dodaios_kael/` déclaré par un point d'entrée Dodaios (`jarvis.tool`,
   `jarvis.realtime`, ... dans `kael/pyproject.toml`).
4. **Nouveaux fichiers** que le build amont doit voir (frontend, routes) : dans un sous-dossier
   `kael/` de leur emplacement naturel, par ex. `dodaios/ui/web/frontend/src/kael/agentmap/`,
   `dodaios/kael/`. Jamais mêlés aux dossiers amont.
5. **Hook dans un fichier amont**, en dernier recours : la plus petite modification qui appelle le
   code Kael (un import, un enregistrement, une inclusion de route, un emplacement de composant).
   Chaque ligne de hook se termine par `# kael-hook: <topic>` (`{/* kael-hook: <topic> */}` en TSX)
   et a une ligne dans `kael/HOOKS.md`. Aucune logique dans un hook.

`git diff upstream/main...kael -- . ':!kael' ':!**/kael/**'` ne doit montrer que des hooks.

## Règles

- Code, commentaires et commits en anglais, comme l'amont ; les textes d'interface dans les
  catalogues de langues, sous le préfixe de clé `kael.`.
- Un patch tolère la dérive de l'amont : il échoue bruyamment dans le journal et laisse le module
  tel que livré (`boot.py`). Aucun test n'est lancé ni ajouté (`AGENTS.md` racine, « Pas de tests
  »).
- `DODAIOS_KAEL_DISABLE=1` démarre Dodaios sans aucun patch, pour distinguer un bogue Kael d'un
  bogue amont.
- Installer dans le venv de l'app avec `pip install ./kael` (pas en mode éditable : le `.pth` doit
  atterrir dans site-packages). Réinstaller après chaque changement.

## Changements de frontend : un build par demande

- L'app sert le bundle compilé (`dodaios/ui/web/dist`), jamais les sources. Une modification de
  source reste invisible jusqu'à `npm run build` (vérification des types plus Vite, environ trois
  minutes sur le Mac mini) et l'installation. Rassembler toutes les modifications d'une demande,
  puis construire une seule fois ; jamais un build par correction.
- Pour une série de retouches d'interface, proposer d'abord le serveur de dev Vite (`npm run dev`
  dans `dodaios/ui/web/frontend/`, port 5173, relaie `/api` et `/ws` vers l'app sur 47821) : les
  modifications s'affichent en quelques secondes, sans build. Il charge la machine ; terminer la
  session par un build normal pour que le bundle servi corresponde aux sources.
- Les commandes passées par `run_shell` de Dodaios expirent à 30 s alors que le build continue.
  Lancer le build détaché avec un journal (`> /tmp/<name>.log 2>&1 &`) et lire le journal ; une
  expiration n'est pas un build raté.
- Deux entrées : l'app de bureau (`index.html`, servie sur `/`) et le compagnon téléphone
  (`m/index.html`, servi sur `/m/`). Avant de placer un contrôle, vérifier sur laquelle est
  l'utilisateur : `<data dir>/kael/client-reports.jsonl` enregistre chaque chargement de page
  (`phoneLayout`, `innerWidth`). « Réglages » désigne la vue Réglages de l'app de bureau, pas le
  menu latéral du téléphone.
