# Bibliothèque hors ligne WariSat Desktop

La bibliothèque hors ligne conserve les vidéos autorisées sur le PC, dans le dossier utilisateur WariSat : `userData/offline-media`.

## Détection et téléchargement

1. Ouvrir le serveur Films.
2. Lancer une vidéo : le bouton **Télécharger** de la barre WariSat s'active lorsqu'une ou plusieurs sources vidéo compatibles sont détectées.
3. Le bouton **Télécharger** du site Films est aussi pris en charge : son fichier vidéo est intercepté par Electron, suivi dans Hors ligne puis importé dans la bibliothèque une fois terminé. Le bouton Télécharger de WariSat reste disponible si le site n’expose pas de téléchargement natif.
4. Ouvrir **Hors ligne** depuis la barre WariSat pour suivre les transferts actifs, leur progression, les annuler et consulter la bibliothèque terminée.
5. Dans la bibliothèque, choisir **Lire** pour lancer d’abord le lecteur intégré. Si le codec n’est pas pris en charge par Chromium, WariSat bascule automatiquement vers MPV natif sur le même fichier local. Choisir **Supprimer** pour libérer l'espace disque.

Les téléchargements sont réservés au serveur Films. Le menu est intégré à la barre supérieure : aucun bouton flottant ni fenêtre de téléchargement séparée n'est utilisé.

## Formats pris en charge

- Fichiers vidéo directs : MKV, MP4, M4V, WebM, MOV, TS et AVI. Les téléchargements natifs du site Films sont enregistrés dans le même gestionnaire Hors ligne.
- HLS VOD non chiffré, avec playlist complète EXT-X-ENDLIST et ressources compatibles avec le gestionnaire hors ligne. HLS est une solution de repli quand aucun fichier direct n’est disponible, pas le format final du film.

L’IA privilégie les fichiers directs MKV, MP4, M4V, WebM, MOV, TS et AVI. Les playlists HLS ne sont inspectées qu’en solution de repli. Les flux HLS en direct/incomplets, les sources chiffrées ou protégées et les flux DASH non pris en charge sont refusés. Le mécanisme ne contourne ni DRM ni contrôle d’accès. La source doit autoriser le téléchargement.

Deux téléchargements peuvent être actifs simultanément. La limite est de 20 Go par téléchargement. La progression est envoyée pendant la réception des données, même lorsque le serveur ne fournit pas de taille totale. Les téléchargements incomplets sont supprimés au redémarrage.

## Accès hors ligne

Après une connexion réussie avec un abonnement actif, WariSat conserve une autorisation locale chiffrée limitée à 24 heures, et jamais au-delà de l’expiration de l’abonnement.

Un compte administrateur vérifié par Supabase reçoit également une autorisation locale chiffrée limitée à 24 heures, sans dépendre d'une date d'expiration d'abonnement. La déconnexion manuelle supprime cette autorisation. Un retour du réseau est nécessaire pour confirmer à nouveau l'identité et le rôle administrateur après expiration de la fenêtre locale.

Une révocation à distance ne peut être connue qu'au retour du réseau. L'accès local de 24 heures est une tolérance hors ligne, pas une garantie contre une révocation pendant une période sans connexion.

## Confidentialité et sécurité

- Les URL signées, cookies et en-têtes d'authentification ne sont pas enregistrés dans l'index local.
- Les ressources réseau détectées par WariSat sont récupérées via le proxy média local sécurisé. Les téléchargements natifs du site sont enregistrés dans un dossier temporaire privé puis importés dans la bibliothèque après validation du fichier.
- Les téléchargements sont limités aux flux détectés sur la vue native Films et revérifiés dans le processus principal.
- La lecture hors ligne passe par un serveur local lié à 127.0.0.1, sans exposer les fichiers sur le réseau.
- Les métadonnées persistées sont limitées au titre, au format, à la taille, à l’identifiant local et à la date du téléchargement.
