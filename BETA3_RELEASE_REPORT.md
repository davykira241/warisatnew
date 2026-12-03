# WariSat Desktop 3.0.0-beta.1

## Distribution

- Edition laboratoire: `Warisat-Beta-3.0-VYPN-Lab-x64.exe`

## Validation automatisée

- 24 tests unitaires passent sur Linux.
- Syntaxe JavaScript vérifiée pour les modules Electron modifiés.
- Les tests visuels Windows restent à effectuer sur Windows x64.

## Etat de compatibilité

- L’édition laboratoire utilise MPV.exe hors du renderer: fenêtre native intégrée avec `--wid` sous Windows, contrôle via pipe IPC.
- Le test d'intégration graphique réel reste à effectuer sur Windows x64.
- MPVJS/PPAPI n'est pas intégré: son paquet publié est ancien et nécessite une DLL mpv Windows x64 absente du dépôt.
- L'édition laboratoire n'est pas présentée comme PPAPI-compatible.
- L’édition laboratoire conserve ses sessions et données utilisateur dans son profil dédié.

## Protections

- L’iframe Electron conserve Node.js désactivé, l’isolation active, le sandbox actif et `webSecurity` actif; aucun switch global `no-sandbox`.
- StreamProxy limite a localhost avec jeton de session, expiration, validation DNS/SSRF et redirections limitees.
- Les commandes de fenêtre sont limitees au renderer principal de confiance.
- Le module VPN utilise des actions natives allowlistées, DPAPI au repos et le service officiel WireGuard for Windows.
