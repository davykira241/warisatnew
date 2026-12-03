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
- Cocher « Se souvenir de moi », se connecter puis relancer l’application : la session et l’adresse e-mail doivent être restaurées sans saisir le mot de passe. Décocher puis se connecter : après redémarrage, une nouvelle connexion doit être demandée. Vérifier qu’aucun mot de passe n’est stocké.

## Installation Windows x64

- Installer sur une machine Windows x64 propre sans Node.js ni MPV préinstallés.
- Vérifier le démarrage, MPV embarqué, bibliothèques nécessaires, accès Supabase et serveurs intégrés.
- Mettre à jour l’installation et confirmer que les données utilisateur sont préservées; désinstaller et vérifier la suppression des fichiers de programme.

Les tests navigateur réels, Supabase et installateur Windows nécessitent un environnement contrôlé correspondant; ils ne sont pas remplacés par les tests unitaires Node.js.

## VPN WireGuard

- Installer le logiciel officiel WireGuard for Windows avant le test.
- Importer une configuration `.conf` valide fournie par un fournisseur autorisé.
- Vérifier que les champs privés ne sont jamais affichés dans l’interface, les journaux ou les fichiers JSON.
- Se connecter via l’interface et vérifier que l’état passe à « Connecté » depuis le service Windows réel.
- Vérifier l’adresse IP publique avant, pendant et après la connexion.
- Vérifier la résolution DNS et les changements DNS annoncés par la configuration.
- Vérifier IPv4, IPv6, le redémarrage Windows, le changement Wi-Fi/Ethernet et la restauration du réseau après déconnexion.
- Déconnecter brutalement, puis vérifier que le service redémarre dans un état cohérent.
- Tester HLS et MPV pendant la connexion VPN, avec Adblock activé puis désactivé.
- Tester Adblock seul, VPN seul, puis les deux protections simultanément.
- Utiliser une configuration invalide ou malveillante et vérifier son rejet sans modification du système.
- Désinstaller le tunnel et vérifier que le service, les fichiers temporaires et les règles réseau sont supprimés ou restaurés.
- Ne pas certifier le kill switch tant que les tests de fuite réseau n’ont pas été effectués sous une rupture simulée du tunnel.
