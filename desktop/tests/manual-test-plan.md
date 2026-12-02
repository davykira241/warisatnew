# Protocole de validation manuelle WariSat Desktop

Effectuer ces essais avec des serveurs HTTP/HTTPS contrôlés et des médias autorisés. Ne pas utiliser de sources qui contournent un DRM ou un contrôle d’accès.

## Streaming

- Tester MP4 et HLS sur HTTPS puis HTTP, MPEG-DASH, MPEG-TS, WebM, M4V, MOV et MKV.
- Vérifier une redirection HTTP 302, une URL signée, un `Referer` requis, des cookies de session de même domaine et les requêtes Range.
- Tester un média CORS refusé, une URL invalide/inaccessible et un manifeste HLS/DASH avec segments relatifs.
- Dans une page HTTPS de test intégrée à l’iframe, demander un flux HTTP; vérifier que Chromium signale le blocage, que l’avis WariSat affiche l’origine et le motif sans paramètres signés, et que la lecture MPV ne démarre qu’après le clic.
- Copier l’URL depuis l’avis puis vérifier que les paramètres signés sont conservés dans le presse-papiers, mais masqués dans l’avis.
- Confirmer que les cookies d’un domaine différent et les en-têtes Authorization ne sont jamais transmis.

## Navigation et compte

- Changer KO/VA/HU, utiliser précédent/suivant/actualiser, ouvrir une nouvelle fenêtre, utiliser le plein écran et la touche Échap.
- Vérifier le bloqueur, les réglages TV, les raccourcis clavier, les favoris et les paramètres visuels.
- Vérifier connexion, création de compte, restauration de session, expiration d’abonnement, rôle administrateur et déconnexion avec le projet Supabase de test.

## Installation Windows x64

- Installer sur une machine Windows x64 propre sans Node.js ni MPV préinstallés.
- Vérifier le démarrage, MPV embarqué, bibliothèques nécessaires, accès Supabase et serveurs intégrés.
- Mettre à jour l’installation et confirmer que les données utilisateur sont préservées; désinstaller et vérifier la suppression des fichiers de programme.

Les tests navigateur réels, Supabase et installateur Windows nécessitent un environnement contrôlé correspondant; ils ne sont pas remplacés par les tests unitaires Node.js.
