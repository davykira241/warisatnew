# WariSat Android / Android TV

Cette branche produit une application Android séparée de WariSat Desktop. Elle réutilise l'interface et les fonctions communes de WariSat, mais remplace le shell Electron par Capacitor.

## Environnements visés

- Smartphones et tablettes Android avec écran tactile.
- Android TV / Google TV avec télécommande directionnelle (D-pad).
- Android 7.0 (API 24) ou version ultérieure, selon la matrice de support Capacitor 8.

## Préparer l'environnement

Installer Node.js 22 or later, Android Studio, le SDK Android et Java 21. Puis, à la racine du dépôt :

```sh
npm install
npm run build:android
npx cap add android
node scripts/patch-android-mainactivity.cjs
npx cap sync android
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

- La barre supérieure défile horizontalement au doigt.
- Les boutons principaux ont une zone tactile d'au moins 44 px.
- Après masquage automatique, une poignée « Menu » reste disponible en haut de l'écran.
- Un appui sur cette poignée ou un balayage vers le bas depuis le bord supérieur fait réapparaître la barre.
- Le bouton « Masquer » replie manuellement la barre.

### Android TV / télécommande

- La flèche Haut fait réapparaître la barre si elle est masquée.
- Le bouton Retour agit comme Échap : il ferme d'abord les tiroirs, puis replie ou rouvre la barre.
- Les flèches gauche/droite peuvent déplacer le focus entre les commandes; OK/Entrée active le contrôle sélectionné.
- L'activité passe automatiquement en paysage et en mode immersif sur un appareil Android TV détecté.

Le serveur Films utilise le repli iframe sur Android, alors que la version Desktop conserve sa WebContentsView native. MPV et le VPN WireGuard natif Windows ne sont pas embarqués dans cette version Android; la lecture directe disponible dépend des codecs et capacités du WebView Android.

## Configuration et limites

L'URL et la clé Supabase `anon/publishable` sont toujours celles du client public. Ne jamais y ajouter une clé `service_role` ou `sb_secret`. Les droits sensibles doivent rester contrôlés par RLS et les Edge Functions.

Les serveurs distants peuvent refuser l'intégration dans une WebView ou imposer des restrictions d'encadrement, de cookies, de DRM ou de lecture. Le blocage publicitaire natif Brave adblock-rust et le VPN WireGuard Desktop ne sont pas portés automatiquement par Capacitor : ce sont des chantiers Android natifs distincts à valider.

Le dossier `android/` est généré par `npx cap add android` et est volontairement ignoré par Git dans cette première chaîne CI. Les modifications spécifiques de MainActivity sont appliquées par `scripts/patch-android-mainactivity.cjs`.
