# WariSat Android / Android TV — Architecture cible V1

## 1. Objectif produit

WariSat Android n'est pas un simple emballage de la version Desktop. Il doit devenir un environnement de navigation et de streaming autonome, décliné en deux expériences adaptées :
- **Mobile** : interaction tactile, gestes, commandes rapprochées, orientation paysage après authentification et affichage immersif.
- **Android TV** : interface à distance de visionnage, focus D-pad explicite, navigation sans écran tactile et commandes multimédia.

La branche `android-smarttv` reste isolée de `main`. Aucun code Android ne doit fragiliser la version Desktop stable.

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
2. proposer le lecteur natif Media3/ExoPlayer pour les URL de médias directes et autorisées que WariSat peut lire de façon fiable.
Ne pas tenter d'extraire ou de contourner un flux DRM. Ne pas annoncer une compatibilité universelle : codecs, profils, DRM et appareil restent déterminants.

**Premier lot Media3 implémenté dans la branche :** ExoPlayer avec les modules HLS, DASH, `media3-datasource-okhttp` et UI en version stable **1.11.1**. Le lecteur natif est un overlay Android `PlayerView` qui reçoit les URL directes saisies par l'utilisateur. Les commandes natives, l'état de lecture et les erreurs remontent à l'interface WariSat ; la télécommande D-pad et le bouton Retour sont routés vers le lecteur quand il est visible. Le lecteur du site reste le chemin de compatibilité pour les pages qui exigent leur session, leur DRM ou leur lecteur propriétaire.

La couche réseau OkHttp applique le User-Agent et le Referer du site source. Elle récupère les cookies pour l'URL réelle de chaque requête, y compris après une redirection vers un CDN, puis enregistre les cookies de réponse dans le magasin partagé avec WebView. Les cookies ne sont donc pas recopiés en bloc vers un hôte tiers. Le lecteur accepte HTTPS par défaut. L'utilisateur peut activer explicitement « Autoriser les flux HTTP non chiffrés » pour les serveurs qui ne proposent que HTTP ; l'intercepteur vérifie également les requêtes de segments et les redirections. Cette option a un risque réseau : le flux peut être intercepté ou modifié. Le manifeste autorise le cleartext au niveau applicatif pour les sources legacy, mais WariSat n'envoie une requête HTTP au Media3 qu'après ce consentement. Ce paramètre doit rester désactivé par défaut.

**À valider sur appareils physiques :** HLS, DASH, MP4, pistes audio, sous-titres, télécommande TV, fermeture et retour au serveur. Cette intégration est un premier lecteur direct, pas une extraction automatique des flux depuis les pages Web. Ne pas utiliser de version RC en production.

### Adblock Engine
Responsabilités : filtrage réseau des domaines publicitaires/trackers connus, protection anti-pop-up, listes actualisables, liste blanche par site, statistiques et mode de compatibilité.
Le moteur Electron/Brave de Desktop n'est pas réutilisable tel quel dans Android. Le premier lot Android utilise les règles natives de requêtes sortantes `outboundProxyRules` d'InAppBrowser 8.28+ avec une liste conservatrice de 19 domaines publicitaires connus. L'activation/désactivation recrée la WebView afin que les règles soient appliquées au démarrage de la session. Cette protection est volontairement partielle : elle ne remplace pas encore les listes EasyList/Brave, les filtres cosmétiques ni la protection contre les trackers non répertoriés.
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

Le navigateur natif utilise un transport HTTP natif pour appliquer les règles de filtrage sortant. Ce transport ne doit pas dépendre uniquement du résolveur DNS système : le module WariSat embarque un résolveur DNS UDP qui tente **Google Public DNS (8.8.8.8)**, puis le DNS local **192.168.1.254**, puis le résolveur Android configuré sur l'appareil. Le même résolveur est utilisé par le client HTTP du navigateur natif et par Media3/OkHttp, afin que les pages, redirections, manifestes et segments vidéo suivent une politique cohérente.

Cette résolution est limitée aux requêtes réseau de WariSat ; elle ne modifie pas le DNS global du téléphone et ne crée pas de VPN local. Le DNS du routeur 192.168.1.254 n'est joignable que lorsque l'appareil se trouve sur un réseau qui expose cette adresse. Si le réseau bloque les requêtes DNS UDP externes, le résolveur tente le routeur puis le DNS Android. La résolution personnalisée ne contourne ni un blocage IP, ni un filtrage opérateur, ni une indisponibilité du serveur distant.

## 3. Règles de routage des contenus

| Contenu demandé | Chemin préféré | Repli |
|---|---|---|
| Catalogue / site interactif | Browser Engine | Écran d'erreur réseau explicite |
| Lecteur intégré au site | WebView du site | Diagnostic du site / codec |
| URL média directe HLS | Media3 HLS | Lecteur du site |
| URL média directe DASH | Media3 DASH | Lecteur du site |
| MP4 / progressive | Media3 | Lecteur du site |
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
- **Lecteur natif Media3 initial intégré** : ExoPlayer, HLS, DASH, UI native, commandes, télécommande et retour au navigateur.
- **Saisie d'URL directe intégrée** au lecteur WariSat. L'intégration automatique avec la détection des flux des pages sera un lot séparé.
- **Consentement HTTP explicite** dans le lecteur ; HTTPS reste le choix par défaut.
- À réaliser : journal structuré DNS/TLS/HTTP/codec/DRM, matrice de test des serveurs, pistes audio/sous-titres, reprise et tests sur matériel réel.
- Le lecteur du site reste le repli en cas d'incompatibilité ou de DRM.

### Phase C — Protection Android
- **Lot initial implémenté** : 19 domaines publicitaires connus transmis à la WebView par règles natives sortantes ; politique popup cohérente ; activation/désactivation depuis les paramètres Android.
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
1. être isolé dans `android-smarttv` ;
2. inclure des tests de logique lorsque possible ;
3. passer la compilation CI ;
4. produire un artefact clairement identifié comme debug ou release ;
5. être testé sur un téléphone et un appareil Android TV avant validation fonctionnelle.

La compilation réussie est une preuve de construction, pas une preuve de lecture vidéo ou de compatibilité réseau sur appareil réel.
