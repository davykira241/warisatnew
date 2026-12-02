# WariSat Desktop 3.0.0-beta.1

## Distribution

- Edition standard: `Warisat-Desktop-3.0-Preview-x64.exe`
- Edition laboratoire: `Warisat-Beta-3.0-VYPN-Lab-x64.exe`

## Validation automatisée

- 24 tests unitaires passent sur Linux.
- Syntaxe JavaScript vérifiée pour les modules Electron modifiés.
- Les tests visuels Windows restent à effectuer sur Windows x64.

## Etat de compatibilité

- Les deux éditions utilisent MPV.exe hors du renderer: fenêtre native intégrée avec `--wid` sous Windows, contrôle via pipe IPC.
- Le test d'intégration graphique réel reste à effectuer sur Windows x64.
- MPVJS/PPAPI n'est pas intégré: son paquet publié est ancien et nécessite une DLL mpv Windows x64 absente du dépôt.
- L'édition laboratoire n'est pas présentée comme PPAPI-compatible.
- Les profils laboratoire et standard conservent leurs sessions et données utilisateur séparées.

## Protections

- WebContentsView distant: Node.js désactivé, isolation active, sandbox active, webSecurity active; aucun switch global `no-sandbox`.
- StreamProxy limite a localhost avec jeton de session, expiration, validation DNS/SSRF et redirections limitees.
- Les commandes de fenêtre sont limitees au renderer principal de confiance.
