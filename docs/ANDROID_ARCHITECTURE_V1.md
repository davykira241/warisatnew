# WariSat Android / Android TV — Architecture cible V1

## 1. Objectif produit

WariSat Android n'est pas un simple emballage de la version Desktop. Il doit devenir un environnement de navigation et de streaming autonome, décliné en deux expériences adaptées :
- **Mobile** : interaction tactile, gestes, commandes rapprochées, orientation paysage après authentification et affichage immersif.
- **Android TV** : interface à distance de visionnage, focus D-pad explicite, navigation sans écran tactile et commandes multimédia.

La branche `tv-smart-only` reste isolée des branches smartphone et Desktop. Aucun code Android ne doit fragiliser la version Desktop stable.

## 2. Architecture par domaines

### Application / UI
Responsabilités : authentification, session, abonnement, choix des serveurs, paramètres, identité visuelle WariSat et présentation Mobile/TV.
Les règles métier partagées restent communes autant que possible ; les contrôles tactiles, focus TV et fonctions natives passent par des adaptateurs de plateforme.

### Browser Engine
Responsabilités : navigation HTTP(S), cookies, stockage de session, historique, fenêtres secondaires, téléchargements contrôlés, diagnostics réseau et rendu des sites.
La WebView native existante est conservée comme première couche de compatibilité avec les sites distants. Les pop-ups HTTP(S) inconnus ne sont pas assimilés automatiquement à des publicités : de nombreux lecteurs s'ouvrent sur un autre domaine. Les domaines publicitaires connus sont filtrés, les autres fenêtres restent gérées à l'intérieur de WariSat.
Les schémas dangereux ou non HTTP(S) ne doivent jamais être ouverts arbitrairement.

### Media Engine
Responsabilités : lecture, pause, recherche, piste audio, sous-titres, plein écran, reprise et commandes télécommande.
Stratégie à deux voies :
1. conserver le lecteur du site lorsque celui-ci dépend de DRM, d'une session Web complexe ou d'un mécanisme propriétaire ;
2. proposer le lecteur natif LibVLC pour les URL de médias directes et autorisées que WariSat peut lire de façon fiable.
Ne pas tenter d'extraire ou de contourner un flux DRM. Ne pas annoncer une compatibilité universelle : codecs, profils, DRM et appareil restent déterminants.

**Lecteur natif de test LibVLC 3.7.8 :** un overlay Android `VLCVideoLayout` reçoit les URL directes saisies par l'utilisateur. Il gère HLS, DASH et les formats progressifs pris en charge par les codecs disponibles sur l'appareil. Les commandes de lecture, l'état et les erreurs remontent à l'interface WariSat ; le bouton Retour et les touches média sont routés vers le lecteur lorsqu'il est visible. Cette intégration remplace l'ancien lecteur natif Media3/ExoPlayer sur `tv-smart-only`. Les lecteurs appartenant aux sites distants restent inchangés dans leurs WebViews.

LibVLC reçoit le User-Agent du WebView Android et le Referer du site source. Dans ce lot de test, la synchronisation des cookies du WebView vers LibVLC n'est pas implémentée ; les pages dépendantes de cookies de session doivent donc conserver leur lecteur intégré. Le lecteur direct ne doit pas être utilisé pour contourner un mécanisme de session ou de DRM.

Les requêtes LibVLC passent par le serveur local **streamProxy**, lié exclusivement à 127.0.0.1 sur un port éphémère. Pour les flux directs, le proxy accepte SOCKS5 avec authentification RFC 1929 ; le mot de passe est un jeton aléatoire conservé uniquement en mémoire. La méthode CONNECT ouvre un tunnel TCP sans déchiffrer TLS : le chiffrement HTTPS reste de bout en bout. Le User-Agent et le Referer sont transmis au moteur LibVLC avant l'ouverture du flux. Le même service conserve son interface HTTP/OkHttp pour les ressources médias des WebViews.

Pour les WebView Capgo, seul le trafic reconnu comme média (manifestes, extensions audio/vidéo, demandes Range et types Accept audio/vidéo) est intercepté et transmis au même streamProxy. La réponse est remise à WebView à l'adresse d'origine ; les références relatives des manifestes HLS/DASH continuent ainsi à fonctionner et chaque segment repasse par la même protection. Les pages, formulaires, appels API et autres ressources gardent le réseau natif Android : aucun proxy global n'est appliqué à la navigation.

Chaque destination est résolue et contrôlée avant la connexion. Les adresses loopback, privées, link-local, uniques locales IPv6, multicast et plages réservées sont refusées ; cette validation est répétée à chaque nouvelle connexion et redirection. Le DNS fournit les adresses vérifiées directement au transport pour éviter une seconde résolution non contrôlée. Le proxy n'accepte que les connexions entrantes provenant de loopback et refuse les méthodes autres que GET/HEAD pour les flux.

Le lecteur direct accepte HTTPS par défaut. L'utilisateur peut activer explicitement « Autoriser les flux HTTP non chiffrés » pour les serveurs qui ne proposent que HTTP. Cette option comporte un risque réseau : le flux peut être intercepté ou modifié. Le proxy bloque les ports HTTP conventionnels lorsque cette option reste désactivée. Ce paramètre doit rester désactivé par défaut.

**À valider sur appareils physiques :** HLS, DASH, MP4, pistes audio, sous-titres, télécommande TV, fermeture et retour au serveur. Cette intégration est un premier lecteur direct, pas une extraction automatique des flux depuis les pages Web. Ne pas utiliser de version RC en production.

### Adblock Engine
Responsabilités : filtrage réseau des domaines publicitaires/trackers connus, protection anti-pop-up, listes actualisables, liste blanche par site, statistiques et mode de compatibilité.
Le moteur Electron/Brave de Desktop n'est pas réutilisable tel quel dans Android. Le filtrage Android utilise un moteur natif Brave JNI appelé depuis l'interception des requêtes WebView ; le chemin outboundProxyRules reste vide afin de préserver le réseau normal de WebView. La protection média streamProxy est indépendante du bloqueur : elle ne décide pas si une requête est publicitaire, elle contrôle le transport des seules ressources média identifiées. Cette protection reste volontairement partielle et ne remplace pas l'ensemble des listes EasyList/Brave, les filtres cosmétiques ou la détection de tous les trackers.
Règles de sécurité :
- filtrer par correspondance connue et vérifiable, jamais par blocage global d'un domaine inconnu ;
- ne pas bloquer les hôtes first-party, CDN vidéo, API ou manifestes médias sans preuve ;
- possibilité de désactiver la protection par site pour diagnostiquer un lecteur ;
- afficher clairement l'état réel du moteur. Une fonction non intégrée ne doit jamais apparaître comme active.

### Network / VPN Engine
Responsabilités : état réseau, DNS, tunnel VPN, import/export de configuration, autorisations Android, reconnexion et fermeture sûre.
L'intégration cible est le tunnel WireGuard Android (bibliothèque officielle embarquable) à travers le cycle de vie Android `VpnService`. Le script PowerShell Desktop ne doit jamais être appelé depuis Android.
Le VPN doit obtenir l'autorisation explicite du système, gérer la révocation et fermer proprement le tunnel. Les scénarios VPN tiers simultané et DNS privé doivent être traités comme des contraintes, pas comme des garanties.

### DNS natif Android

Le résolveur WarisatDnsResolver est utilisé par streamProxy pour les requêtes sortantes du proxy. Sa politique est explicite : **DNS 1 : 8.8.8.8**, puis **DNS 2 : 192.168.1.254**, puis le résolveur Android configuré sur l'appareil. Le DNS local 192.168.1.254 n'est interrogé que lorsque le réseau actif est Wi-Fi et que la table de routage Android confirme une route vers cette adresse. Il n'est jamais essayé sur le réseau mobile par défaut. Le résolveur Android reste le dernier recours et conserve donc Private DNS ou le DNS du VPN selon la configuration du système.

Cette résolution est limitée au trafic média WariSat ; elle ne modifie pas le DNS global du téléphone et ne crée pas de VPN local. Les réponses DNS sont contrôlées avant utilisation. Une réponse contenant une adresse privée ou réservée est rejetée au lieu d'être transmise au réseau. La connexion utilise l'adresse déjà validée, ce qui réduit le risque de DNS rebinding. La résolution personnalisée ne contourne ni un blocage IP, ni un filtrage opérateur, ni une indisponibilité du serveur distant.

Le DNS n'est pas appliqué à toute la navigation : les pages et API non média de WebView continuent d'utiliser le résolveur Android natif. Cette limitation est volontaire pour conserver la compatibilité et éviter de ralentir ou de casser les connexions Web ordinaires.

## 3. Règles de routage des contenus

| Contenu demandé | Chemin préféré | Repli |
|---|---|---|
| Catalogue / site interactif | Browser Engine | Écran d'erreur réseau explicite |
| Lecteur intégré au site | WebView du site | Diagnostic du site / codec |
| URL média directe HLS | LibVLC | Lecteur du site |
| URL média directe DASH | LibVLC | Lecteur du site |
| MP4 / progressive | LibVLC | Lecteur du site |
| Flux protégé DRM | Lecteur du fournisseur | Ne pas contourner le DRM |
| Pop-up publicitaire connu | Bloqué | Journal de diagnostic |
| Pop-up lecteur sur autre domaine | WebView gérée dans WariSat | Navigation intégrée au parent si la fenêtre ne peut être affichée |

Le moteur devra distinguer les erreurs DNS, TLS/certificat, HTTP, redirections, cookies, contenu mixte, codec, DRM et échec du lecteur. Un message générique « page non disponible » ne suffit pas pour diagnostiquer les erreurs.

## 4. Design system et expérience

### Principes communs
- Palette sombre WariSat, contrastes élevés et accent rouge/or.
- Affiches et contenu mis au premier plan ; outils et paramètres restent secondaires.
- Animations sobres, rapides et respectueuses des performances des appareils modestes.
- États de chargement, erreur, vide, hors-ligne et reprise cohérents.
- Accessibilité clavier/télécommande : ordre de focus stable, focus visible, aucune action essentielle réservée au toucher.

### Mobile
- Zone tactile minimale de 44 dp pour les commandes principales.
- Contrôles du lecteur accessibles sans masquer le contenu.
- Menu masquable, récupération par geste de bord et indication discrète lorsqu'il est masqué.
- Écrans d'authentification et de récupération conservant une ergonomie téléphone.

### Android TV
- Navigation D-pad et bouton Retour cohérente dans chaque écran.
- Focus à contraste élevé et déplacements prévisibles.
- Typographie et affiches lisibles à distance.
- Pas de petits boutons tactiles transposés tels quels sur TV.

## 5. Architecture de code cible

```text
app/
  core/
    session/
    subscriptions/
    settings/
    servers/
  platform/
    android/
      browser/
      media/
      adblock/
      vpn/
      diagnostics/
    desktop/
      adapters/
  ui/
    mobile/
    tv/
    shared/
scripts/
  android/
    popup-policy.mjs
    popup-policy.test.mjs
```

Ce découpage est une cible progressive. Ne pas déplacer massivement les fichiers existants en une seule opération : chaque migration doit garder une version compilable et testable.

## 6. Phases et critères d'acceptation

### Phase A — Navigation et stabilité (implémentation initiale réalisée ; validation appareil à venir)
- Politique de pop-ups testée.
- Lecteurs multi-domaines gardés à l'intérieur de WariSat.
- Pop-ups publicitaires connus filtrés.
- Navigation Retour restaure le contexte parent.
- Compilation APK et tests unitaires verts dans CI (validation des tests de politique ; les essais vidéo sur matériel réel restent obligatoires).

### Phase B — Diagnostic et lecture
- **Lecteur natif LibVLC intégré pour test** : HLS, DASH, formats progressifs, UI native, commandes, télécommande et retour au navigateur.
- **Saisie d'URL directe intégrée** au lecteur WariSat. L'intégration automatique avec la détection des flux des pages sera un lot séparé.
- **Consentement HTTP explicite** dans le lecteur ; HTTPS reste le choix par défaut.
- **streamProxy natif intégré** à LibVLC via SOCKS5 authentifié et aux sous-requêtes média identifiées des WebView ; les pages et API ordinaires ne sont pas proxifiées.
- À valider par tests automatisés et sur appareils physiques : ordre DNS, refus SSRF, redirections, cookies, en-têtes, requêtes Range, HLS/DASH, MP4, navigation non média, pistes audio/sous-titres, reprise et stabilité mémoire.
- À réaliser : journal structuré DNS/TLS/HTTP/codec/DRM et matrice de diagnostic des serveurs.
- Le lecteur du site reste le repli en cas d'incompatibilité ou de DRM.

### Phase C — Protection Android
- **Lot initial implémenté** : filtrage des requêtes avec le moteur Brave natif JNI ; politique popup cohérente ; activation/désactivation depuis les paramètres Android.
- Les sous-options Publicités/Trackers/Pop-ups restent désactivées sur Android jusqu'à l'intégration de leurs moteurs dédiés.
- À réaliser : listes versionnées et actualisables, whitelist native, filtres cosmétiques, compteurs réels et tests non-régression catalogue/lecteur/connexion.
- L'interface annonce une protection partielle et ne promet pas un blocage complet.

### Phase D — VPN Android
- Service WireGuard utilisant `VpnService`.
- Consentement Android, notifications et cycle de vie.
- DNS, reconnexion, révocation, arrêt et absence de fuite validés.
- Tests sans VPN, avec VPN WariSat et avec VPN tiers lorsque possible.

### Phase E — Expérience Mobile / TV et livraison
- Parcours tactile complet sur téléphone.
- Parcours D-pad complet sur Android TV.
- Tests de performances, rotation, reprise, audio et mémoire.
- APK debug d'essai puis APK release signée séparément.

## 7. Qualité / livraison

Chaque changement doit :
1. être isolé dans `tv-smart-only` ;
2. inclure des tests de logique lorsque possible ;
3. passer la compilation CI ;
4. produire un artefact clairement identifié comme debug ou release ;
5. être testé sur un téléphone et un appareil Android TV avant validation fonctionnelle.

La compilation réussie est une preuve de construction, pas une preuve de lecture vidéo ou de compatibilité réseau sur appareil réel.
