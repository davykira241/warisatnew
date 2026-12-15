# Warisat

## Configuration Supabase

Le site utilise Supabase Auth pour les comptes et `public.profiles` pour les abonnements. Les politiques RLS empêchent un utilisateur de modifier son échéance ou son statut. Les nouveaux comptes reçoivent un essai d’un jour.

1. Créez un projet Supabase et gardez son mot de passe de base de données privé.
2. Dans **SQL Editor**, exécutez [`supabase/schema.sql`](./supabase/schema.sql), puis [`supabase/device-sessions.sql`](./supabase/device-sessions.sql). Ce second script active la limite commune de trois appareils Android/PC, la libération des sessions et la révocation à distance.
4. Créez le compte administrateur dans **Authentication → Users** avec **Add user**.
5. Dans le SQL Editor, promouvez ce compte administrateur. Remplacez l’adresse par la sienne :

   ```sql
   update auth.users
   set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"admin"}'::jsonb
   where email = 'ADMIN_EMAIL_HERE';
   ```

   Déconnectez puis reconnectez le compte pour renouveler son jeton d’accès.
6. Dans **Project Settings → API**, copiez l’URL du projet et la clé publique **anon/publishable** dans [`supabase-config.js`](./supabase-config.js). Ces deux valeurs sont destinées au navigateur. N’y mettez jamais une clé `service_role`.
7. Dans le tableau de bord Supabase, ajoutez `SUPABASE_SERVICE_ROLE_KEY` aux secrets des fonctions Edge. Déployez ensuite la fonction qui liste, crée, bloque, renouvelle et supprime les comptes :

   ```sh
   supabase login
   supabase link --project-ref VOTRE_PROJECT_REF
   supabase functions deploy admin-user-management
   ```

   La clé `service_role` reste uniquement dans les secrets Supabase et n’est jamais publiée dans le dépôt ou le navigateur.
8. Dans **Authentication → URL Configuration**, définissez l’URL publique Netlify comme **Site URL** pour les confirmations d’adresse e-mail.
9. Publiez l’application. Les utilisateurs se créent depuis l’onglet **Créer un compte**; l’administrateur gère ensuite les renouvellements dans le panneau d’administration.

Les comptes de l’ancien système local ne sont pas importés : leurs mots de passe n’étaient pas stockés dans un format migrable vers Supabase Auth. Les utilisateurs devront créer un nouveau compte. Les paramètres et images d’apparence restent locaux au navigateur.

### Gestion directe depuis Supabase Studio

Dans **Authentication → Users**, utilisez **Add user** pour créer un compte. Le déclencheur SQL crée son profil avec un essai d’un jour. Pour bloquer ou débloquer un compte depuis le **SQL Editor**, exécutez :

```sql
select * from public.set_warisat_user_blocked('client@example.com', true);  -- bloquer
select * from public.set_warisat_user_blocked('client@example.com', false); -- débloquer
```

Pour renouveler un abonnement, utilisez une durée de `1`, `3`, `7`, `30`, `60` ou `365` jours. Le renouvellement repart de la date d’échéance si elle est encore valide, sinon de maintenant; il débloque également le compte :

```sql
select * from public.renew_warisat_subscription('client@example.com', 30);
```

Pour supprimer un compte, supprimez-le dans **Authentication → Users**. La clé étrangère supprime automatiquement son profil. Les fonctions SQL de blocage et de renouvellement sont exécutables par `postgres` (SQL Editor) et `service_role`, pas par les utilisateurs du site. Exécutez de nouveau [`supabase/schema.sql`](./supabase/schema.sql) pour installer ces fonctions si le schéma avait déjà été appliqué.

## WariSat Desktop et streaming

La version Web conserve le lecteur HTML5 et HLS.js; elle reste soumise aux formats du navigateur, aux règles CORS et aux protections HTTP/HTTPS. Le navigateur Electron conserve `contextIsolation`, `sandbox`, `nodeIntegration: false` et `webSecurity: true`. Il ne désactive pas les protections Chromium.

Dans Desktop, le moniteur CDP observe les événements réseau des frames et cibles enfants attachées. Il classe les manifestes HLS/DASH et les médias directs et présente une action manuelle lorsqu’une requête média échoue avec un motif de blocage. Aucun flux détecté n’est lancé automatiquement. Les URL affichées masquent les paramètres de requête; le bouton de copie et l’action de lecture utilisent la valeur intacte.

MPV est lancé hors du renderer et contrôlé par pipe IPC. Sous Windows, il est intégré dans une fenêtre native dédiée via `--wid`; sur les autres plateformes, MPV garde sa propre fenêtre. Pour les flux détectés dans la session Electron, WariSat transmet uniquement le User-Agent, Referer et Origin autorisés ainsi que les cookies applicables au domaine du flux. Les cookies sont conservés dans un fichier temporaire privé, puis supprimés à l’arrêt. Les en-têtes Authorization et les cookies d’autres domaines ne sont pas transmis. La lecture ne contourne ni DRM ni autorisation d’accès.

Les limites restent liées au serveur, à l’authentification permise, aux formats/codecs de la distribution MPV et aux pilotes Windows. Le MPV upstream épinglé importe notamment le chargeur Vulkan du système; son absence sur une installation Windows peut empêcher son démarrage. Il faut donc effectuer le test sur une installation propre avec les pilotes graphiques visés avant publication.

### Développement

```sh
npm ci
npm run start:lab
npm test
```

En développement, MPV peut être sélectionné par `MPV_PATH`; sur les builds Windows il est préparé depuis la distribution upstream épinglée ci-dessous. Supabase et HLS.js sont encore chargés depuis un CDN, comme dans la version Web, et nécessitent une connexion Internet. La clé Supabase intégrée est une clé publique anon/publishable; ne jamais y mettre `service_role`.

### Générer l’installateur Windows x64

Exécuter sur Windows x64 avec Node.js 22 et PowerShell :

```powershell
npm ci
npm test
npm run dist:lab:win64
```

`dist:lab:win64` prépare MPV et ses fichiers de licence, vérifie le SHA-256 de l’archive upstream et son architecture PE x64, puis lance electron-builder/NSIS. Le résultat attendu est `dist-app/Warisat-Beta-3.0-VYPN-Lab-x64.exe`. NSIS permet de choisir le dossier d’installation et crée les raccourcis Bureau et Menu Démarrer. Les paramètres restent dans le profil utilisateur Electron et ne sont pas supprimés lors d’une mise à jour.

### VPN WireGuard Windows

WariSat Desktop peut importer une configuration WireGuard `.conf` fournie par l’utilisateur. Le tunnel est géré par le logiciel officiel WireGuard for Windows installé sur le poste. Les opérations privilégiées passent par [`scripts/warisat-vpn-helper.ps1`](./scripts/warisat-vpn-helper.ps1); le renderer Electron ne reçoit ni n’exécute de commande système arbitraire.

- Avant la première connexion, installez WireGuard for Windows dans `C:\Program Files\WireGuard`.
- Importez uniquement une configuration explicitement autorisée par votre fournisseur.
- Les clés privées ne sont jamais renvoyées à l’interface ni écrites dans les journaux.
- Les fichiers `.conf` sont convertis en blobs protégés avec DPAPI au niveau de l’utilisateur Windows.
- Le statut affiché provient des services Windows `WireGuardTunnel$Warisat-*`.
- Le kill switch n’est pas annoncé comme actif tant que les scénarios de fuite réseau n’ont pas été certifiés.
- Aucun serveur VPN, pays ou emplacement n’est inventé par l’application.

Architecture cible officielle: [`embeddable-dll-service`](https://github.com/WireGuard/wireguard-windows/tree/master/embeddable-dll-service). Cette première version utilise le binaire officiel `wireguard.exe` comme backend de service installé. Elle ne mélange pas Wintun avec un autre backend.

La distribution MPV est épinglée dans [`scripts/prepare-mpv.ps1`](./scripts/prepare-mpv.ps1) sur le paquet `mpv-x86_64-20261111-git-bcde6b93cc.7z` de [shinchiro/mpv-winbuild-cmake](https://github.com/shinchiro/mpv-winbuild-cmake/releases/tag/20261111). Le script vérifie le SHA-256 publié par GitHub et récupère les notices/licences mpv correspondantes. Les fichiers générés dans `build/mpv/win-x64` ne sont pas suivis par Git. Voir [`desktop/mpv/THIRD-PARTY-NOTICES.txt`](./desktop/mpv/THIRD-PARTY-NOTICES.txt); les obligations de source correspondante pour toutes les dépendances statiquement liées doivent être satisfaites avant diffusion commerciale ou publique. L’installateur n’est pas signé Authenticode.

### CI et publication

Le workflow [build-windows.yml](./.github/workflows/build-windows.yml) exécute les tests et génère un artifact `.exe` téléchargeable sur les exécutions Actions. Un tag `v*` publie l’installateur dans une GitHub Release; les tags avec suffixe, par exemple `v1.0.0-beta.1`, sont publiés comme préversions et les tags sans suffixe comme versions stables.

### Protocole de validation manuelle

Suivre [`desktop/tests/manual-test-plan.md`](./desktop/tests/manual-test-plan.md) pour les flux HTTP/HTTPS, HLS/DASH, redirections, cookies, navigation, Supabase et l’installation Windows. Les tests unitaires Node.js ne remplacent pas un essai d’installation propre ni le test CDP sur une page intégrée réelle.


## Release Android / Android TV 4.8.0

La publication signée est déclenchée par le tag `android-v4.8.0`. Le workflow génère un APK signé pour distribution directe et un AAB signé pour Google Play. Les icônes et le splash Android sont générés à partir de `image/logo.png` avec `@capacitor/assets`.

Configurer les secrets GitHub du dépôt avant de créer le tag :
- `ANDROID_KEYSTORE_BASE64` : contenu base64 du keystore de signature Android privé.
- `ANDROID_KEYSTORE_PASSWORD` : mot de passe du keystore.
- `ANDROID_KEY_ALIAS` : alias de la clé.
- `ANDROID_KEY_PASSWORD` : mot de passe de la clé.

Le fichier keystore ne doit jamais être commité dans Git. Conserver une sauvegarde hors ligne sécurisée : la même clé sera nécessaire pour signer les mises à jour futures. Le build Android de Pull Request reste un APK debug non destiné à la distribution officielle.


## Préparer la signature officielle Android 4.8.0

Le dépôt ne contient pas et ne doit jamais contenir le keystore privé. Générez-le une seule fois sur votre PC de confiance. Ne recréez pas cette clé pour les mises à jour ultérieures.

Dans PowerShell, depuis un dossier privé (pas dans le dépôt Git), exécutez :

```powershell
keytool -genkeypair -v -keystore "$env:USERPROFILE\warisat-release.jks" -storetype JKS -keyalg RSA -keysize 2048 -validity 10000 -alias warisat-release
```

Java demande le mot de passe du keystore et les informations du certificat. Choisissez un mot de passe long et unique, puis gardez le fichier `warisat-release.jks` et les mots de passe dans une sauvegarde chiffrée hors du dépôt.

Encodez ensuite le keystore pour le secret GitHub :

```powershell
$keystore = "$env:USERPROFILE\warisat-release.jks"
[Convert]::ToBase64String([IO.File]::ReadAllBytes($keystore)) | Set-Clipboard
```

Dans GitHub → dépôt `warisatnew` → **Settings → Secrets and variables → Actions**, créez ces quatre *Repository secrets* :

| Secret | Valeur |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | La valeur Base64 copiée dans le presse-papiers |
| `ANDROID_KEYSTORE_PASSWORD` | Mot de passe du keystore |
| `ANDROID_KEY_ALIAS` | `warisat-release` |
| `ANDROID_KEY_PASSWORD` | Mot de passe de la clé (il peut être identique) |

Ne collez jamais le keystore, le Base64 ou les mots de passe dans une discussion, un commit, un fichier de configuration ou un journal GitHub.

Après la configuration des secrets et la fusion du changement Android, le tag `android-v4.8.0` déclenchera la génération et la vérification de l’APK signé et de l’AAB signé. Le workflow bloque la publication si les secrets ou la signature manquent.

**Attention aux mises à jour :** les builds précédents produits par le workflow étaient des APK de débogage. Une installation 4.7 debug ne peut généralement pas être mise à jour directement avec la nouvelle signature de production ; il faudra la désinstaller avant d’installer le premier APK officiel (les données locales de l’application peuvent être perdues). Une fois cette clé de production établie, il faudra la réutiliser pour chaque mise à jour.

Pour Google Play, l’AAB est signé avec cette clé comme clé d’importation. Google Play App Signing peut ensuite gérer la clé de distribution. Si l’APK distribué hors Play doit pouvoir être mis à jour par la version distribuée par Play, il faudra configurer Play App Signing avec la même clé de signature d’application, plutôt que laisser Google en générer une différente. Voir la documentation Android officielle.
