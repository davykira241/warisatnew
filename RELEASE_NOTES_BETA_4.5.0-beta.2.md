# WariSat Beta 4.5.0-beta.2 — Notes de préversion

## Correctifs du serveur Films

- Blocage explicite des redirections publicitaires connues, notamment le domaine `w1fky.com`, avant les exceptions appliquées aux ressources vidéo.
- Les redirections publicitaires détectées lors de l'ouverture d'une fenêtre secondaire sont filtrées au lieu d'être chargées dans la vue Films.
- Les erreurs `ERR_ABORTED (-3)` et `ERR_BLOCKED_BY_CLIENT (-20)` sont considérées comme des annulations attendues et ne provoquent plus l'écran « Impossible de charger Films ».
- Les erreurs des navigations secondaires annulées ne sont plus remontées comme des erreurs fatales de la page Films.

## Détection vidéo et MPV

- Suppression de la notification contextuelle affichée à chaque détection de flux.
- La détection demeure silencieuse en arrière-plan.
- Aucun lancement automatique de MPV n'est déclenché par la détection ; la lecture reste une action volontaire.

## Évolutions conservées de la Beta 4.5

- Films continue d'utiliser une `WebContentsView` native Electron.
- KO, VA et HU conservent leur mode d'affichage existant.
- La session persistante, la navigation et la synchronisation de la zone d'affichage Films sont conservées.

## Vérifications automatisées

- Tests unitaires du projet, dont les nouveaux tests de blocage des redirections Monetag.
- Contrôle de la gestion des erreurs d'annulation et de la détection silencieuse.
- Compilation de l'installateur Windows x64 et vérification de l'installateur par GitHub Actions.

## Limites des essais

La compilation automatisée ne remplace pas les essais interactifs sur Windows. La lecture réelle de plusieurs vidéos, les changements rapides de serveur, le plein écran et l'absence de notifications MPV doivent encore être vérifiés sur un poste utilisateur.
