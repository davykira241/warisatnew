# WariSat Android / Android TV

Cette branche produit une application Android séparée de WariSat Desktop. Elle réutilise l'interface et les fonctions communes de WariSat, mais remplace le shell Electron par Capacitor.

## Environnements visés

- Smartphones et tablettes Android avec écran tactile.
- Android TV / Google TV avec télécommande directionnelle (D-pad).
- Android 7.0 (API 24) ou version ultérieure, selon la matrice de support Capacitor 8.

## Préparer l'environnement

Installer Node.js 24, Rust stable avec la cible `wasm32-unknown-unknown`, `wasm-pack`, Android Studio, le SDK Android et Java 21. Puis, à la racine du dépôt :

```sh
npm install
npm run build:android
npx cap add android
node scripts/patch-android-mainactivity.cjs
npx cap sync android
npm run test:android
```

Ouvrir ensuite le projet `android/` dans Android Studio ou générer un APK de test :

```sh
cd android
./gradlew assembleDebug
```

Sous Windows, utiliser `gradlew.bat assembleDebug`.

Le workflow GitHub Actions **Build WariSat Android APK** effectue ces étapes et publie l'APK de débogage comme artifact téléchargeable. Cet APK sert aux essais; il ne s'agit pas encore d'une version signée destinée au Play Store.

## Commandes de navigation

### Smartphone / tactile

- Après connexion, l'application passe en paysage verrouillé et en mode immersif plein écran : les barres de statut et de navigation sont masquées, et l'affichage peut utiliser les bords autour de la découpe caméra.
- L'écran de connexion conserve l'orientation normale du téléphone et les barres système visibles.
- La barre supérieure défile horizontalement au doigt; les boutons principaux gardent une zone tactile d'au moins 44 px.
- Quand le menu est masqué, aucun bouton flottant « Menu » ne reste à l'écran.
- Pour le faire réapparaître, tirer vers le bas depuis le bord supérieur de l'écran. Android peut d'abord afficher temporairement ses barres système; WariSat utilise cet événement pour rouvrir le menu.
- Le bouton « Masquer » replie la barre de navigation.

### Android TV / télécommande

- L'application fonctionne en paysage et en mode immersif après authentification.
- La flèche Haut fait réapparaître le menu s'il est masqué.
- Le bouton Retour agit comme Échap : il ferme d'abord les tiroirs, puis replie ou rouvre la barre.
- Les flèches gauche/droite peuvent déplacer le focus entre les commandes; OK/Entrée active le contrôle sélectionné.

Sur Android, KO, VA, HU et Films sont ouverts comme pages principales dans une WebView native gérée par `@capgo/capacitor-inappbrowser`, et non dans une iframe. La WebView native est placée derrière l'interface Capacitor : WariSat garde donc son menu au premier plan, redimensionne la zone du serveur lorsque le menu se masque/réapparaît et lui transmet les gestes tactiles. Les fenêtres secondaires HTTP(S) sont conservées comme WebViews gérées par WariSat, y compris lorsqu'un lecteur s'ouvre sur un domaine vidéo différent. Une liste de domaines publicitaires connus reste disponible en solution de repli ; les schémas non HTTP(S) sont refusés. Les fenêtres de lecteur restent dans l'application et leur fermeture restaure la page parent. La politique des fenêtres et la classification des requêtes Brave sont testées dans `scripts/android/*.test.mjs`. Lorsque la protection est activée et que les listes ont été chargées, les requêtes HTTP(S) de la WebView sont déléguées au moteur officiel `brave/adblock-rust`, compilé en WebAssembly pour Android. Les listes EasyList, EasyPrivacy, uAssets et Brave sont enregistrées dans IndexedDB pour les lancements hors ligne. Le moteur applique les règles réseau et les sélecteurs cosmétiques spécifiques à la page ; les règles de domaines connues restent le repli si le premier téléchargement échoue. Le nombre de listes disponibles et le compteur des requêtes bloquées sont affichés dans le panneau de protection. La première initialisation du moteur nécessite une connexion Internet.

Sur Desktop, Films conserve sa `WebContentsView` Electron native et MPV. Sur la branche TV, les URL directes sont lues par LibVLC 3.7.8 (HLS, DASH et formats progressifs compatibles) dans un affichage natif plein écran. Les lecteurs intégrés aux sites KO, VA, HU et Films restent dans leurs WebViews, notamment pour les sessions Web complexes et les contenus DRM. LibVLC utilise le décodage matériel quand l'appareil le permet, avec un tampon réseau adapté aux TV peu puissantes. Son trafic TCP passe par le streamProxy local via SOCKS5 authentifié ; le résolveur WariSat contrôle chaque destination et refuse les adresses privées/réservées. HTTPS reste le choix par défaut ; l'option explicite « Autoriser les flux HTTP non chiffrés » active les ports HTTP conventionnels. Le User-Agent et le Referer sont fournis au lecteur. Les cookies de la WebView ne sont pas encore synchronisés vers LibVLC : pour les contenus qui en dépendent, le lecteur intégré au site reste le choix de compatibilité. Le paquet Android ne conserve que les bibliothèques natives ARM 32/64 bits. Le VPN WireGuard Windows n'est toujours pas embarqué dans Android.

## Configuration et limites

L'URL et la clé Supabase `anon/publishable` sont toujours celles du client public. Ne jamais y ajouter une clé `service_role` ou `sb_secret`. Les droits sensibles doivent rester contrôlés par RLS et les Edge Functions.

Le chargement direct dans la WebView évite les restrictions propres aux iframes (par exemple l'interdiction d'encadrement), mais les serveurs peuvent encore refuser les WebView, imposer des restrictions de cookies, d'agent utilisateur, de DRM ou de lecture. Le moteur Brave est intégré via le pont `delegateToJs` de Capgo ; il ne remplace pas le moteur Chromium/WebView et ne garantit pas une protection identique à l'ensemble du navigateur Brave. Le VPN WireGuard Desktop n'est pas porté automatiquement par Capacitor.

Le dossier `android/` est généré par `npx cap add android` et est volontairement ignoré par Git dans cette première chaîne CI. Les modifications spécifiques de MainActivity sont appliquées par `scripts/patch-android-mainactivity.cjs`.


## Architecture cible V1

Voir [`docs/ANDROID_ARCHITECTURE_V1.md`](docs/ANDROID_ARCHITECTURE_V1.md) pour les domaines Browser, Media, Adblock et VPN, la stratégie de repli des lecteurs, les décisions de sécurité et les critères d'acceptation par phase.


## Lecteur natif LibVLC

La branche `tv-smart-only` utilise LibVLC **3.7.8** pour les URL directes. Le lecteur natif plein écran comprend lecture/pause, recherche temporelle, volume, progression et commandes de télécommande. Les bibliothèques natives intégrées sont limitées à ARMv7 et ARM64 pour les TV/TV box. Le streamProxy local expose un accès SOCKS5 avec authentification aléatoire ; le DNS WariSat vérifie les destinations avant chaque connexion et le tunnel TLS reste chiffré de bout en bout. Le lecteur du site reste prioritaire pour les contenus exigeant cookies de session, DRM ou logique Web propriétaire. La compilation CI valide l'intégration Java/Gradle ; seule une lecture réelle sur la G-Hero permet de juger la fluidité.


## Mise à l'échelle de l'interface TV Beta

La taille de base de l'interface est calculée à partir de la largeur et de la hauteur du viewport avec `clamp()`, `vw` et `vh`. Les petits écrans conservent une taille plancher lisible, les téléphones ont une adaptation séparée et les tablettes ne sont plus classées comme téléphones uniquement parce qu'elles sont tactiles. La WebView distante utilise un zoom de texte à 100 % et le zoom gestuel reste désactivé ; les pages externes gardent leur propre mise en page et leurs propres limites.


Le code source Rust du moteur est conservé dans `brave-adblock/`, à la racine du dépôt ; il est séparé du dossier `android/` que Capacitor génère lors de la préparation de la plateforme native.
