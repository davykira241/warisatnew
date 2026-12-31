# Bibliothèque hors ligne WariSat Desktop

La bibliothèque hors ligne conserve les vidéos autorisées sur le PC, dans le dossier utilisateur WariSat : userData/offline-media.

## Détection et téléchargement

1. Ouvrir le serveur Films ou un autre serveur vidéo.
2. Dès qu'une réponse vidéo téléchargeable est détectée, le bouton flottant **WariSat · Télécharger** apparaît au-dessus de la page.
3. Ouvrir le menu du bouton, vérifier ou modifier le titre, puis choisir **Télécharger ce flux**.
4. Pour consulter les transferts, ouvrir **Hors ligne** depuis la barre WariSat. La page est indépendante des serveurs et affiche les transferts actifs, leur progression, le volume reçu, l'annulation, ainsi que la bibliothèque des vidéos terminées.
5. Dans la bibliothèque, choisir **Lire** pour lancer MPV à partir du fichier local, ou **Supprimer** pour libérer l'espace disque.

L'assistant Films est une vue native WariSat séparée, superposée à la vue Films. Sur les autres serveurs, le bouton est rendu dans l'interface WariSat au-dessus de la page intégrée. Aucun téléchargement ne démarre automatiquement lors de la détection.

## Formats pris en charge

- Fichiers vidéo directs : MP4, M4V, WebM, MOV et MKV.
- HLS VOD non chiffré, avec playlist complète EXT-X-ENDLIST, segments autonomes et pistes audio intégrées.

Les flux HLS en direct, les variantes avec pistes audio ou sous-titres séparés, les plages d’octets, les flux DASH et les playlists HLS chiffrées ou protégées sont refusés. Le mécanisme ne contourne ni DRM ni contrôle d’accès. La source doit autoriser le téléchargement.

Deux téléchargements peuvent être actifs simultanément. La limite est de 20 Go par téléchargement. La progression est envoyée pendant la réception des données, même lorsque le serveur ne fournit pas de taille totale. Les téléchargements incomplets sont supprimés au redémarrage.

## Accès hors ligne

Après une connexion réussie avec un abonnement actif, WariSat conserve une autorisation locale chiffrée. Elle permet de rouvrir la page Hors ligne au démarrage sans réseau pendant 24 heures maximum, et jamais au-delà de l’expiration de l’abonnement. Une vérification en ligne réussie renouvelle cette fenêtre ; une déconnexion manuelle ou une suspension connue du compte la supprime. Une révocation à distance ne peut être connue qu’au retour du réseau.

## Confidentialité et sécurité

- Les URL signées, cookies et en-têtes d’authentification ne sont pas enregistrés dans l’index local.
- Les ressources réseau sont récupérées via le proxy média local sécurisé de WariSat.
- L'assistant flottant Films utilise une vue native dédiée et un preload isolé ; le site Films ne reçoit pas les permissions IPC de WariSat.
- La lecture hors ligne passe par un serveur local lié à 127.0.0.1, sans exposer les fichiers sur le réseau.
- Les métadonnées persistées sont limitées au titre, au format, à la taille, à l’identifiant local et à la date du téléchargement.
