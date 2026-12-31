# Bibliothèque hors ligne WariSat Desktop

La bibliothèque hors ligne conserve les vidéos autorisées sur le PC, dans le dossier utilisateur WariSat : userData/offline-media.

## Formats pris en charge

- Fichiers vidéo directs : MP4, M4V, WebM, MOV et MKV.
- HLS VOD non chiffré, avec playlist complète EXT-X-ENDLIST, segments autonomes et pistes audio intégrées.

Les flux HLS en direct, les variantes avec pistes audio ou sous-titres séparés, les plages d’octets, les flux DASH et les playlists HLS chiffrées ou protégées sont refusés. Le mécanisme ne contourne ni DRM ni contrôle d’accès. La source doit autoriser le téléchargement.

## Utilisation

1. Ouvrir le serveur Films et attendre qu’un flux vidéo exploitable soit détecté.
2. Ouvrir Lecteur MPV, puis choisir Télécharger.
3. Donner un nom au fichier. Le téléchargement et sa progression apparaissent dans Hors ligne.
4. Dans Hors ligne, choisir Lire pour démarrer MPV sans réseau, ou Supprimer pour libérer l’espace disque.

Deux téléchargements peuvent être actifs simultanément. La limite est de 20 Go par téléchargement. Les téléchargements incomplets sont supprimés au redémarrage.

Après une connexion réussie avec un abonnement actif, WariSat conserve une autorisation locale chiffrée. Elle permet de rouvrir la bibliothèque au démarrage sans réseau pendant 24 heures maximum, et jamais au-delà de l’expiration de l’abonnement. Une vérification en ligne réussie renouvelle cette fenêtre ; une déconnexion manuelle ou une suspension connue du compte la supprime. Une révocation à distance ne peut être connue qu’au retour du réseau.

## Confidentialité et sécurité

- Les URL signées, cookies et en-têtes d’authentification ne sont pas enregistrés dans l’index local.
- Les ressources réseau sont récupérées via le proxy média local sécurisé de WariSat.
- La lecture hors ligne passe par un serveur local lié à 127.0.0.1, sans exposer les fichiers sur le réseau.
- Les métadonnées persistées sont limitées au titre, au format, à la taille, à l’identifiant local et à la date du téléchargement.
