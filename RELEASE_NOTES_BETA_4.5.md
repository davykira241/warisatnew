# WariSat Beta 4.5 — Notes de préversion

## Nouveautés

- Le serveur **Films** utilise désormais une `WebContentsView` native Electron au lieu de l'iframe utilisée par les serveurs classiques.
- KO, VA et HU conservent leur mode d'affichage actuel dans l'iframe.
- Les deux moteurs partagent la même zone d'affichage de WariSat.
- La vue Films conserve sa session pendant le passage d'un serveur à l'autre.
- Les commandes retour, suivant et actualiser sont dirigées vers le moteur actif.
- La géométrie de la vue native est synchronisée avec la zone d'affichage, le redimensionnement et les transitions du menu.
- Les tiroirs et les fenêtres de l'application peuvent reprendre la priorité d'affichage.
- La surveillance des flux vidéo est raccordée au contenu Films. La détection ne lance pas MPV automatiquement ; la lecture alternative reste une action volontaire.
- La vue Films est nettoyée à la déconnexion et à la fermeture de WariSat.

## Vérifications automatisées

- Installation des dépendances sur le runner Windows.
- Tests unitaires du projet.
- Contrôle de syntaxe des scripts Electron et du JavaScript de l'interface.
- Compilation de l'installateur Windows x64 et vérification de son existence.

## À vérifier pendant les essais

Cette version est une préversion. Il faut encore effectuer des essais interactifs sur Windows concernant le positionnement natif, le menu au survol, le plein écran, les tiroirs, la navigation et les changements rapides de serveur.
