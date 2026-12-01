# mr-merge

Mod Claude Code pour voir la CI et les checks d'une merge request GitLab ou
d'une pull request GitHub, et la merger, sans ouvrir le navigateur.

## Ce qu'il fait

- **Clic droit sur un lien de MR/PR** dans la conversation (app de bureau) :
  - « Voir la CI et merger » ouvre le panneau de la MR ;
  - « Merger maintenant si c'est vert » merge tout de suite, ou dit pourquoi
    ce n'est pas possible ;
  - « Merger dès que c'est vert » active l'auto-merge (ou merge tout de suite
    si c'est déjà vert).
- **Panneau « Merge requests »** : statut (prête, CI en cours, en échec,
  revue requise…), jobs CI et checks avec lien vers les logs, approbations,
  boutons Merger, Merger quand c'est vert, Annuler l'auto-merge, Approuver,
  choix de la méthode (merge, squash, rebase). Il se rafraîchit seul toutes
  les 15 secondes tant que la CI tourne.
- **`/mr <lien>`** ouvre une MR dans le panneau, **`/mr`** seul liste tes MR
  et PR ouvertes (à relire, à toi, assignées).

## Connexion

Le mod passe par `gh` et `glab` déjà connectés là où tourne la session.
Sans eux, renseigne un token dans les réglages du mod (`githubToken`,
`gitlabToken` avec le scope `api`). Dans les sessions cloud de Claude,
GitHub marche tel quel ; GitLab demande `glab` et `GITLAB_TOKEN` dans
l'environnement cloud.

## Réglages

`mergeMethod` (merge, squash, rebase), `deleteBranch` (supprimer la branche
après le merge), `githubHosts` (GitHub Enterprise compris), `gitlabHosts`
(pour la liste), `githubToken`, `gitlabToken`.

## Installation

Dans un terminal Claude Code :

```
/plugin install mr-merge --marketplace Yayaw-SAS/mr-merge
```

Dans l'app de bureau : + à côté du champ de saisie, Plugins, Add marketplace
avec `Yayaw-SAS/mr-merge`, puis Add plugin.

Le clic gauche sur un lien ouvre toujours le navigateur : c'est le clic droit
qui passe par le mod.
