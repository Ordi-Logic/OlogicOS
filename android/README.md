# OlogicOS Android

Application compagnon : interface mobile du serveur (WebView), appairage par QR, envoi de l'état du téléphone au module `mobile-devices`, notifications, messages, demandes d'approbation du Co-Pilote (boutons Approuver/Refuser), sonnerie de recherche, position et réseau (avec consentement), échange de fichiers avec les stockages associés au téléphone
(menu **Fichiers**, **Partager → OlogicOS**)
(protocole : [docs/modules/mobile-devices.md](../docs/modules/mobile-devices.md)). Android 10 ou plus récent, serveur en HTTPS.

- `core/` : logique sans Android (protocole, file d'attente, certificat épinglé), testée sur la JVM.
- `app/` : écrans, service de premier plan, stockage du jeton (Keystore). Inclus seulement si le SDK Android est présent.

## Construire
JDK 17 et SDK Android 35 (`ANDROID_HOME`) :
```sh
./gradlew :core:test :app:lintDebug :app:assembleDebug   # APK : app/build/outputs/apk/debug/
```

## Publier
Un tag `android-vX.Y.Z` construit l'APK signé et l'attache à une release GitHub. Avant le tag, mettre à jour `versionCode` et
`versionName` dans `app/build.gradle.kts`.

Clé de signature, à créer **une seule fois** et à conserver hors du dépôt : sans elle, les téléphones refusent les mises à jour.
```sh
keytool -genkeypair -v -keystore ologicos.jks -alias ologicos -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 ologicos.jks | gh secret set ANDROID_KEYSTORE_BASE64
gh secret set ANDROID_KEYSTORE_PASSWORD
gh secret set ANDROID_KEY_ALIAS      # ologicos
gh secret set ANDROID_KEY_PASSWORD
```

## Mise à jour par la console
À partir de 0.4.0, le module **Téléphones** propose la dernière release `android-v*` au téléphone, qui télécharge l'APK depuis son
serveur et l'installe. La première fois, Android demande d'autoriser l'application à installer des applications et de confirmer ;
ensuite (Android 12 et plus), l'installation peut être silencieuse. La release doit être signée avec la même clé.

## Limites
- Position, réseau et consommation : désactivés tant que l'utilisateur ne les accepte pas (écran « Données partagées »). La position exige
  « Toujours autoriser » ; sans services Google, elle peut être plus lente à obtenir en intérieur.
- Les messages arrivent par une connexion gardée ouverte (sans Firebase) : sans l'exemption d'optimisation de batterie, Android la suspend
  en veille et ils n'arrivent qu'au réveil. Certains fabricants arrêtent le service malgré tout.
- Les téléchargements lancés depuis l'interface web ne fonctionnent pas dans l'application : utiliser le menu **Fichiers**.
- Fichiers : pas de sauvegarde automatique des photos ni de reprise d'un transfert interrompu.
- Certificat auto-signé : confirmé par son empreinte à l'appairage ; le temps réel de l'interface peut se limiter au mode HTTP.
