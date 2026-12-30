#!/usr/bin/env bash
# Installateur d'OlogicOS : télécharge la dernière release GitHub (vérifiée par SHA-256) et l'installe
# en Docker, en local avec systemd ou en local avec PM2. Aide : ./install.sh --help
set -euo pipefail

REPO="Ordi-Logic/OlogicOS"
MODE=""
DIR="/opt/ologicos"
SVC_USER="ologicos"
PORT="3000"
VERSION=""
MONGO_URI_OPT=""
ROLE="master"
MASTER_URL=""
ENROLL_TOKEN=""
MASTER_FP=""
SAT_NAME=""
SVC_NAME="ologicos"
INSTALL_NODE=0
INSTALL_MONGO=0
ASSUME_YES=0
DRY_RUN=0
CONVERT=0
SAT_ID=""
DIR_SET=0

APP=""
STAGING=""
TMP=""
CREATED_DIR=0

if [[ -t 1 ]]; then
  B=$'\e[1m'; G=$'\e[32m'; Y=$'\e[33m'; R=$'\e[31m'; N=$'\e[0m'
else
  B=""; G=""; Y=""; R=""; N=""
fi
step() { printf '\n%s==> %s%s\n' "$B" "$*" "$N"; }
ok()   { printf '  %s✓%s %s\n' "$G" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*" >&2; }
die()  { printf '  %s✗ %s%s\n' "$R" "$*" "$N" >&2; exit 1; }
# Problème non bloquant : signalé tout de suite, puis rappelé à la toute fin.
DEFERRED=()
FAILED=0
defer() { warn "$*"; DEFERRED+=("$*"); }
show_deferred() {
  [[ ${#DEFERRED[@]} -gt 0 ]] || return 0
  printf '\n%sÀ corriger :%s\n' "$Y" "$N" >&2
  local m
  for m in "${DEFERRED[@]}"; do warn "$m"; done
}
have() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
Installateur d'OlogicOS (Linux, à lancer en root)

Usage : sudo bash install.sh [options]
Sans option, le script pose les questions nécessaires.

  --mode <docker|systemd|pm2>  Méthode d'installation
  --dir <chemin>               Dossier d'installation (défaut : /opt/ologicos, application dans <dir>/app)
  --user <nom>                 Utilisateur système du service, modes systemd et pm2 (défaut : ologicos)
  --port <n>                   Port HTTP (défaut : 3000)
  --version <vX.Y.Z>           Release à installer (défaut : la dernière)
  --mongo-uri <uri>            URI d'une base MongoDB existante
  --role <master|satellite|secondary>
                               master (défaut) ou satellite : agent distant sans MongoDB ni interface, qui se connecte
                               EN SORTANT vers le canal TLS du maître (aucun port à ouvrir sur le site)
                               secondary : satellite avec l'interface, prêt à devenir maître secondaire (ports --port
                               et 3001 ; Node.js 22.15+). Le rôle s'active ensuite dans la console (Satellites)
  --master-url <url>           Satellite : URL du canal satellite du maître (https://hôte:3001, TLS obligatoire)
  --master-fingerprint <sha256:…>  Satellite : empreinte du certificat du maître (affichée par la console ; omettre
                               seulement si le certificat vient d'une autorité reconnue)
  --enroll-token <jeton>       Satellite : jeton d'enrôlement à usage unique (olenr_…), affiché par la console maître
  --satellite-name <nom>       Satellite : nom du satellite (informatif)
  --convert-secondary          Convertit sur place le satellite déjà installé sur cette machine en « secondary » (données,
                               identité et modules conservés ; retour arrière si l'enrôlement ne revient pas). S'utilise avec
                               --satellite-id, --port et, si l'installation n'est pas trouvée seule, --dir
  --satellite-id <id>          Conversion : identifiant du satellite attendu (affiché par la console), contrôlé avant d'agir
  --install-node               Installe Node.js 22 LTS sans demander, s'il est absent ou trop ancien
  --install-mongo              Installe MongoDB 8.0 sans demander, s'il n'est pas détecté
  -y, --yes                    Aucune question : --mode devient obligatoire ; Node.js, MongoDB, Docker
                               et PM2 ne sont installés que sur option explicite (ou déjà présents)
  --dry-run                    Affiche ce qui serait fait, sans rien modifier
  -h, --help                   Cette aide

Exemples :
  sudo bash install.sh
  sudo bash install.sh --mode systemd --install-node --install-mongo -y
  sudo bash install.sh --mode docker --port 8080
  sudo bash install.sh --role satellite --master-url https://maitre.example.com --enroll-token olenr_… -y --mode systemd
  sudo bash install.sh --convert-secondary --satellite-id 66f0… --port 3000 -y
EOF
}

# Les questions sont lues sur /dev/tty : stdin peut être le script lui-même (curl … | sudo bash).
can_ask() { [[ $ASSUME_YES -eq 0 ]] && { : </dev/tty; } 2>/dev/null; }
confirm() {
  can_ask || return 1
  local a
  read -r -p "  $1 [o/N] " a </dev/tty || return 1
  [[ $a =~ ^([oOyY]|oui|yes)$ ]]
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case $1 in
      --mode|--dir|--user|--port|--version|--mongo-uri|--role|--master-url|--master-fingerprint|--enroll-token|--satellite-name|--satellite-id)
        [[ $# -ge 2 && -n $2 ]] || die "L'option $1 attend une valeur."
        case $1 in
          --mode) MODE=$2 ;;
          --dir) DIR=$2; DIR_SET=1 ;;
          --user) SVC_USER=$2 ;;
          --port) PORT=$2 ;;
          --version) VERSION=$2 ;;
          --mongo-uri) MONGO_URI_OPT=$2 ;;
          --role) ROLE=$2 ;;
          --master-url) MASTER_URL=$2 ;;
          --master-fingerprint) MASTER_FP=$2 ;;
          --enroll-token) ENROLL_TOKEN=$2 ;;
          --satellite-name) SAT_NAME=$2 ;;
          --satellite-id) SAT_ID=$2 ;;
        esac
        shift 2 ;;
      --convert-secondary) CONVERT=1; shift ;;
      --install-node) INSTALL_NODE=1; shift ;;
      --install-mongo) INSTALL_MONGO=1; shift ;;
      -y|--yes) ASSUME_YES=1; shift ;;
      --dry-run) DRY_RUN=1; shift ;;
      -h|--help) usage; exit 0 ;;
      *) die "Option inconnue : $1 (voir --help)" ;;
    esac
  done
}

choose_mode() {
  if [[ -z $MODE ]]; then
    can_ask || die "Précisez --mode docker, systemd ou pm2."
    cat <<EOF

  Comment voulez-vous installer OlogicOS ?
    1) Docker       — conteneurs OlogicOS (+ MongoDB pour la console maître)
    2) systemd      — local (Node.js), service système
    3) PM2          — local (Node.js), géré par PM2
EOF
    local c
    read -r -p "  Choix [1-3] : " c </dev/tty
    case $c in 1) MODE=docker ;; 2) MODE=systemd ;; 3) MODE=pm2 ;; *) die "Choix invalide." ;; esac
  fi
  [[ $MODE =~ ^(docker|systemd|pm2)$ ]] || die "Mode invalide : $MODE (docker, systemd ou pm2)."
}

# Satellite ou maître secondaire : s'enrôle auprès d'un maître, sans MongoDB local.
agent() { [[ $ROLE != master ]]; }
# Fichiers Compose du rôle (le maître utilise docker-compose.yml).
compose_files() {
  if [[ $ROLE == secondary ]]; then printf '%s' '-f docker-compose.satellite.yml -f docker-compose.secondary.yml'
  elif agent; then printf '%s' '-f docker-compose.satellite.yml'; fi
}

valid_satellite() {
  [[ $ROLE =~ ^(master|satellite|secondary)$ ]] || die "--role invalide : $ROLE (master, satellite ou secondary)."
  if [[ $ROLE == master ]]; then
    [[ -z $MASTER_URL && -z $MASTER_FP && -z $ENROLL_TOKEN && -z $SAT_NAME ]] || die "--master-url, --master-fingerprint, --enroll-token et --satellite-name ne valent qu'avec --role satellite ou secondary."
    return 0
  fi
  [[ -z $MONGO_URI_OPT ]] || die "Un satellite n'utilise pas MongoDB (un maître secondaire reçoit l'adresse de la base depuis la console) : retirez --mongo-uri."
  local re='^https://[][A-Za-z0-9.:_-]+(/[A-Za-z0-9._~/-]*)?$'
  [[ $MASTER_URL =~ $re ]] || die "--master-url invalide (https://hôte:port du canal satellite, sans identifiants) : le canal est toujours chiffré."
  MASTER_URL=${MASTER_URL%/}
  if [[ -n $MASTER_FP ]]; then
    MASTER_FP=$(printf '%s' "$MASTER_FP" | tr 'A-F' 'a-f' | sed -e 's/^sha256[:=]\{0,1\}//' -e 's/[: -]//g')
    [[ $MASTER_FP =~ ^[0-9a-f]{64}$ ]] || die "--master-fingerprint invalide (SHA-256 : 64 caractères hexadécimaux)."
    MASTER_FP="sha256:$MASTER_FP"
  fi
  [[ $ENROLL_TOKEN =~ ^olenr_[A-Za-z0-9]+\.[A-Za-z0-9_-]+$ ]] || die "--enroll-token invalide (jeton « olenr_… » copié depuis la console maître)."
  [[ -z $SAT_NAME || $SAT_NAME =~ ^[A-Za-z0-9._\ -]{1,60}$ ]] || die "--satellite-name invalide."
  SVC_NAME="ologicos-satellite"
}

valid_mongo_uri() { [[ $1 =~ ^mongodb(\+srv)?://[^[:space:]\'\"]+$ ]]; }

validate_args() {
  valid_satellite
  [[ $PORT =~ ^[0-9]{1,5}$ ]] && ((10#$PORT >= 1 && 10#$PORT <= 65535)) || die "Port invalide : $PORT"
  PORT=$((10#$PORT))
  DIR=${DIR%/}
  [[ $DIR =~ ^/[A-Za-z0-9._/-]+$ && "/$DIR/" != *"/../"* ]] || die "--dir doit être un chemin absolu, sans espace ni « .. »."
  [[ $SVC_USER =~ ^[a-z_][a-z0-9_-]*$ && $SVC_USER != root ]] || die "--user invalide (et ne peut pas être root)."
  if [[ -n $VERSION ]]; then
    VERSION="v${VERSION#v}"
    [[ $VERSION =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] || die "Version invalide : $VERSION"
  fi
  if [[ -n $MONGO_URI_OPT ]]; then
    valid_mongo_uri "$MONGO_URI_OPT" || die "--mongo-uri invalide (mongodb:// ou mongodb+srv://, sans espace ni guillemet)."
  fi
  # Chemin réel : server.js compare import.meta.url à argv[1], un lien symbolique l'empêcherait de démarrer.
  DIR=$(realpath -m -- "$DIR")
  [[ $DIR =~ ^/[A-Za-z0-9._/-]+$ ]] || die "--dir pointe vers un chemin non pris en charge : $DIR"
  APP="$DIR/app"
}

port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

preflight() {
  step "Vérifications"
  [[ $(uname -s) == Linux ]] || die "Ce script ne fonctionne que sous Linux (voir INSTALL.md pour les autres systèmes)."
  if [[ $DRY_RUN -eq 0 ]]; then
    [[ $(id -u) -eq 0 ]] || die "Lancez ce script en root (sudo)."
  fi
  local t
  for t in curl tar gzip sha256sum; do have "$t" || die "Outil manquant : $t"; done

  if [[ -e $APP ]]; then
    die "$APP existe déjà. Rien n'a été modifié : pour mettre à jour, utilisez Paramètres système → Mises à jour."
  fi
  # Le dossier sera donné à l'utilisateur du service : ne jamais s'approprier un dossier déjà occupé.
  if [[ -d $DIR && -n $(ls -A "$DIR") ]]; then
    die "$DIR existe et n'est pas vide. Choisissez un autre dossier avec --dir."
  fi
  if [[ $MODE == systemd || $MODE == pm2 ]]; then
    have systemctl && [[ -d /run/systemd/system ]] || die "systemd est requis pour le mode $MODE (démarrage automatique)."
    have runuser || die "Outil manquant : runuser (paquet util-linux)."
    if have id && id -u "$SVC_USER" >/dev/null 2>&1; then
      [[ $(id -u "$SVC_USER") -ne 0 ]] || die "L'utilisateur $SVC_USER a les droits de root."
    fi
  fi
  if [[ $MODE == systemd && -e /etc/systemd/system/$SVC_NAME.service ]]; then
    die "/etc/systemd/system/$SVC_NAME.service existe déjà. Rien n'a été modifié."
  fi
  if [[ $MODE == pm2 && -e /etc/systemd/system/pm2-$SVC_USER.service ]]; then
    die "/etc/systemd/system/pm2-$SVC_USER.service existe déjà. Rien n'a été modifié."
  fi
  if [[ $ROLE != satellite ]] && port_busy "$PORT"; then die "Le port $PORT est déjà utilisé. Choisissez-en un autre avec --port."; fi
  if [[ $ROLE == secondary ]] && port_busy 3001; then die "Le port 3001 (canal des satellites) est déjà utilisé : un maître secondaire ne s'installe pas sur la machine du maître principal."; fi
  if agent; then ok "Système prêt ($([[ $ROLE == secondary ]] && echo "maître secondaire, port $PORT" || echo satellite), mode $MODE, dossier $DIR, maître $MASTER_URL)"; else ok "Système prêt (mode $MODE, port $PORT, dossier $DIR)"; fi
}

resolve_version() {
  step "Recherche de la release GitHub"
  if [[ -z $VERSION ]]; then
    local json
    json=$(curl -fsSL --retry 3 -H 'Accept: application/vnd.github+json' \
      "https://api.github.com/repos/$REPO/releases/latest") || die "Impossible d'interroger GitHub (réseau, ou limite de requêtes). Réessayez, ou précisez --version."
    [[ $json =~ \"tag_name\"[[:space:]]*:[[:space:]]*\"(v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?)\" ]] || die "Aucune release exploitable trouvée."
    VERSION=${BASH_REMATCH[1]}
  fi
  ok "Version à installer : $VERSION"
}

# ---------------------------------------------------------------- Node.js
# Contrainte de Vite : ^20.19 || >=22.12
node_ok() {
  have node && have npm || return 1
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit((a===20&&b>=19)||(a===22&&b>=12)||a>22?0:1)' 2>/dev/null || return 1
  # Maître secondaire : crochets de résolution de modules (module.registerHooks).
  [[ $ROLE != secondary ]] || node -e 'process.exit(typeof require("node:module").registerHooks==="function"?0:1)' 2>/dev/null || return 1
  node --env-file-if-exists=/dev/null -e '' 2>/dev/null
}

install_node() {
  local arch
  case $(uname -m) in
    x86_64) arch=x64 ;;
    aarch64|arm64) arch=arm64 ;;
    *) die "Architecture $(uname -m) non prise en charge : installez Node.js 22 manuellement." ;;
  esac
  local base="https://nodejs.org/dist/latest-v22.x" sums line file
  sums=$(curl -fsSL --retry 3 "$base/SHASUMS256.txt") || die "Impossible de joindre nodejs.org."
  line=$(grep -E "^[a-f0-9]{64}  node-v22\.[0-9]+\.[0-9]+-linux-$arch\.tar\.gz$" <<<"$sums") || die "Archive Node.js introuvable pour linux-$arch."
  file=${line##* }
  local b
  for b in node npm npx; do
    if [[ -e /usr/local/bin/$b && ! -L /usr/local/bin/$b ]]; then
      die "/usr/local/bin/$b existe et n'est pas un lien : mettez Node.js à jour avec la méthode qui l'a installé."
    fi
  done
  curl -fL --retry 3 --progress-bar -o "$TMP/$file" "$base/$file" || die "Téléchargement de Node.js échoué."
  (cd "$TMP" && sha256sum -c - <<<"$line" >/dev/null) || die "Somme SHA-256 de Node.js incorrecte."
  local dest=/usr/local/lib/nodejs
  mkdir -p "$dest"
  tar -xzf "$TMP/$file" -C "$dest" --no-same-owner
  chmod -R a+rX "$dest/${file%.tar.gz}"
  for b in node npm npx; do ln -sfn "$dest/${file%.tar.gz}/bin/$b" "/usr/local/bin/$b"; done
  hash -r
}

ensure_node() {
  step "Node.js"
  if node_ok; then ok "Node.js $(node -v) ($(command -v node))"; return; fi
  local want="20.19+ ou 22.12+"
  if [[ $ROLE == secondary ]]; then want="22.15+"; fi
  if have node; then
    warn "Node.js $(node -v 2>/dev/null || echo '?') trouvé, mais OlogicOS exige $want (avec npm)."
  else
    warn "Node.js n'est pas installé (version requise : $want)."
  fi
  if [[ $DRY_RUN -eq 1 ]]; then ok "[dry-run] installation de Node.js 22 LTS proposée"; return; fi
  if [[ $INSTALL_NODE -eq 1 ]] || confirm "Installer Node.js 22 LTS (nodejs.org, dans /usr/local) ?"; then
    install_node
    node_ok || die "Node.js a été installé mais reste inutilisable."
    ok "Node.js $(node -v) installé"
  else
    die "Installez Node.js 22 (https://nodejs.org) puis relancez, ou ajoutez --install-node."
  fi
}

# ---------------------------------------------------------------- smbclient (facultatif)
# Seuls les stockages SMB du gestionnaire de fichiers en ont besoin : son absence n'arrête jamais l'installation.
ensure_smbclient() {
  have smbclient && return 0
  if [[ $DRY_RUN -eq 0 && $EUID -eq 0 ]] && have apt-get; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq smbclient </dev/null >/dev/null 2>&1 && { ok "smbclient installé"; return 0; }
  fi
  warn "smbclient absent : les stockages SMB du gestionnaire de fichiers resteront indisponibles (paquet smbclient)."
}

# ---------------------------------------------------------------- ipmitool (facultatif)
# Seul IPMI over LAN (module Server OOB) en a besoin : son absence n'arrête jamais l'installation.
ensure_ipmitool() {
  have ipmitool && return 0
  if [[ $DRY_RUN -eq 0 && $EUID -eq 0 ]] && have apt-get; then
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ipmitool </dev/null >/dev/null 2>&1 && { ok "ipmitool installé"; return 0; }
  fi
  warn "ipmitool absent : les commandes IPMI du module Server OOB resteront indisponibles (paquet ipmitool)."
}

# ---------------------------------------------------------------- Outils MongoDB (facultatif)
# mongodump / mongorestore : sauvegardes du module MongoDB. Leur absence n'arrête jamais l'installation.
ensure_mongo_tools() {
  have mongodump && have mongorestore && return 0
  if [[ $DRY_RUN -eq 0 && $EUID -eq 0 ]] && have apt-get; then
    ( set -e; install_mongo_tools ) >/dev/null 2>&1 </dev/null && { ok "Outils MongoDB installés (mongodump, mongorestore)"; return 0; }
  fi
  warn "mongodump/mongorestore absents : les sauvegardes du module MongoDB resteront indisponibles (paquet mongodb-database-tools)."
}

install_mongo_tools() {
  export DEBIAN_FRONTEND=noninteractive
  # Dépôt déjà configuré (MongoDB installé par ce script ou à la main) : rien à ajouter.
  apt-get install -y -qq mongodb-database-tools && return 0
  # Un second dépôt MongoDB avec une autre clé bloquerait apt : on ne touche pas à une configuration existante.
  grep -rqs "repo.mongodb.org" /etc/apt/sources.list /etc/apt/sources.list.d && return 1
  local id codename distro component arch
  id=$(. /etc/os-release; echo "${ID:-}")
  codename=$(. /etc/os-release; echo "${VERSION_CODENAME:-}")
  case "$id:$codename" in
    debian:bookworm|debian:trixie) distro=debian; component=main ;;
    ubuntu:jammy|ubuntu:noble) distro=ubuntu; component=multiverse ;;
    *) return 1 ;;
  esac
  arch=$(dpkg --print-architecture)
  case "$distro:$arch" in
    debian:amd64|ubuntu:amd64|ubuntu:arm64) ;;
    *) return 1 ;;
  esac
  apt-get update -qq
  apt-get install -y -qq ca-certificates curl gnupg
  local key=/usr/share/keyrings/mongodb-server-8.0.gpg list=/etc/apt/sources.list.d/mongodb-org-8.0.list
  curl -fsSL --retry 3 -o "$TMP/mongodb-tools.asc" https://pgp.mongodb.com/server-8.0.asc
  gpg --batch --yes --dearmor -o "$key" "$TMP/mongodb-tools.asc"
  chmod 644 "$key"
  echo "deb [ arch=$arch signed-by=$key ] https://repo.mongodb.org/apt/$distro $codename/mongodb-org/8.0 $component" > "$list"
  # En cas d'échec, le dépôt ajouté est retiré pour ne pas gêner les mises à jour du système.
  if ! { apt-get update -qq && apt-get install -y -qq mongodb-database-tools; }; then
    rm -f "$list"
    return 1
  fi
}

# ---------------------------------------------------------------- MongoDB
install_mongo() {
  local id="" codename="" distro arch
  if [[ -r /etc/os-release ]]; then
    id=$(. /etc/os-release; echo "${ID:-}")
    codename=$(. /etc/os-release; echo "${VERSION_CODENAME:-}")
  fi
  local component
  case "$id:$codename" in
    debian:bookworm|debian:trixie) distro=debian; component=main ;;
    ubuntu:jammy|ubuntu:noble) distro=ubuntu; component=multiverse ;;
    *) die "Installation automatique de MongoDB prise en charge sur Debian 12/13 et Ubuntu 22.04/24.04 seulement. Installez-le manuellement ou utilisez --mongo-uri." ;;
  esac
  arch=$(dpkg --print-architecture)
  case "$distro:$arch" in
    debian:amd64|ubuntu:amd64|ubuntu:arm64) ;;
    *) die "MongoDB 8.0 n'est pas publié pour $distro/$arch. Utilisez --mongo-uri." ;;
  esac
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq </dev/null
  apt-get install -y -qq ca-certificates gnupg </dev/null
  local key=/usr/share/keyrings/mongodb-server-8.0.gpg
  curl -fsSL --retry 3 -o "$TMP/mongodb.asc" https://pgp.mongodb.com/server-8.0.asc || die "Clé du dépôt MongoDB introuvable."
  gpg --batch --yes --dearmor -o "$key" "$TMP/mongodb.asc"
  chmod 644 "$key"
  echo "deb [ arch=$arch signed-by=$key ] https://repo.mongodb.org/apt/$distro $codename/mongodb-org/8.0 $component" \
    > /etc/apt/sources.list.d/mongodb-org-8.0.list
  apt-get update -qq </dev/null
  apt-get install -y mongodb-org </dev/null || die "Installation de mongodb-org échouée."
  systemctl enable --now mongod
  local i
  for ((i = 0; i < 30; i++)); do
    if port_busy 27017; then ok "MongoDB 8.0 installé (écoute sur 127.0.0.1:27017)"; return; fi
    sleep 1
  done
  die "MongoDB est installé mais ne répond pas : journalctl -u mongod"
}

# Seul x86_64 a la notion d'AVX.
has_avx() { [[ $(uname -m) != x86_64 ]] || grep -qw avx /proc/cpuinfo; }

# Un échec de MongoDB n'arrête pas l'installation : l'assistant web demandera l'URI.
# Sous-shell hors de tout « || » : sinon set -e serait ignoré dans install_mongo.
try_install_mongo() {
  local rc
  set +e
  ( set -e; install_mongo )
  rc=$?
  set -e
  [[ $rc -eq 0 ]] || defer "MongoDB n'a pas été installé ou ne répond pas (voir les messages ci-dessus). Installez-le ou indiquez l'URI d'une base existante dans l'assistant web."
}

ensure_mongo() {
  step "MongoDB"
  if [[ -n $MONGO_URI_OPT ]]; then ok "Base fournie par --mongo-uri"; return; fi
  if port_busy 27017; then ok "MongoDB détecté sur 127.0.0.1:27017"; return; fi
  warn "Aucun MongoDB détecté sur 127.0.0.1:27017."
  if [[ $DRY_RUN -eq 1 ]]; then ok "[dry-run] installer MongoDB, saisir une URI ou continuer sans"; return; fi
  # MongoDB 5+ exige AVX : on avertit avant de proposer l'installation, sans l'interdire.
  has_avx || warn "Ce processeur n'expose pas AVX, requis par MongoDB 5+ : le service risque de ne pas démarrer (sur une VM Proxmox : type de CPU « host »)."
  if [[ $INSTALL_MONGO -eq 1 ]]; then try_install_mongo; return; fi
  if ! can_ask; then warn "On continue sans : l'assistant web demandera l'URI."; return; fi
  cat <<EOF
    1) Installer MongoDB 8.0 sur cette machine
    2) Saisir l'URI d'une base existante
    3) Continuer sans (l'assistant web demandera l'URI)
EOF
  local c
  while true; do
    read -r -p "  Choix [1-3] : " c </dev/tty
    [[ $c =~ ^[123]$ ]] && break
    warn "Choix invalide."
  done
  case $c in
    1) try_install_mongo ;;
    2)
      # Saisie masquée : l'URI peut contenir un mot de passe.
      read -r -s -p "  URI MongoDB : " MONGO_URI_OPT </dev/tty; echo
      if valid_mongo_uri "$MONGO_URI_OPT"; then ok "URI enregistrée"
      else MONGO_URI_OPT=""; defer "URI MongoDB invalide (mongodb:// ou mongodb+srv://, sans espace ni guillemet), ignorée : saisissez-la dans l'assistant web."; fi ;;
    3) ok "L'URI sera demandée par l'assistant web" ;;
  esac
}

# ---------------------------------------------------------------- Docker / PM2
ensure_docker() {
  step "Docker"
  if ! have docker; then
    warn "Docker n'est pas installé."
    if [[ $DRY_RUN -eq 1 ]]; then ok "[dry-run] installation de Docker proposée"; return; fi
    confirm "Installer Docker avec le script officiel get.docker.com ?" || die "Installez Docker + Compose v2 puis relancez."
    curl -fsSL --retry 3 -o "$TMP/get-docker.sh" https://get.docker.com || die "Impossible de joindre get.docker.com."
    sh "$TMP/get-docker.sh" </dev/null || die "Installation de Docker échouée."
  fi
  docker info >/dev/null 2>&1 || die "Le démon Docker ne répond pas (systemctl start docker)."
  docker compose version >/dev/null 2>&1 || die "Docker Compose v2 est requis (paquet docker-compose-plugin)."
  if [[ -n $(docker ps -aq --filter label=com.docker.compose.project=ologicos) ]]; then
    die "Des conteneurs du projet Compose « ologicos » existent déjà. Rien n'a été modifié."
  fi
  ok "$(docker --version)"
}

ensure_pm2() {
  step "PM2"
  if have pm2; then ok "PM2 présent ($(command -v pm2))"; return; fi
  warn "PM2 n'est pas installé."
  if [[ $DRY_RUN -eq 1 ]]; then ok "[dry-run] npm install -g pm2"; return; fi
  confirm "Installer PM2 (npm install -g pm2) ?" || die "Installez PM2 (npm i -g pm2) puis relancez."
  npm install -g pm2 </dev/null || die "Installation de PM2 échouée."
  # Node.js installé par ce script : le binaire global est dans son préfixe, hors du PATH.
  if ! have pm2; then
    local p; p="$(npm prefix -g)/bin/pm2"
    [[ -x $p ]] && ln -sfn "$p" /usr/local/bin/pm2
    hash -r
  fi
  have pm2 || die "PM2 installé mais introuvable dans le PATH."
  ok "PM2 installé"
}

# ---------------------------------------------------------------- Installation
as_user() {
  runuser -u "$SVC_USER" -- env -i HOME="$DIR" PATH="$PATH" PM2_HOME="$DIR/.pm2" "$@" </dev/null
}

download_release() {
  step "Téléchargement d'OlogicOS $VERSION"
  local file="OlogicOS-${VERSION#v}.tar.gz" base="https://github.com/$REPO/releases/download/$VERSION"
  curl -fL --retry 3 --progress-bar -o "$TMP/$file" "$base/$file" || die "Archive $file introuvable dans la release $VERSION."
  curl -fsSL --retry 3 -o "$TMP/SHA256SUMS" "$base/SHA256SUMS" || die "SHA256SUMS absent de la release : installation refusée."
  local line
  line=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 "  " f; exit }' "$TMP/SHA256SUMS")
  [[ $line =~ ^[a-fA-F0-9]{64}\  ]] || die "Aucune somme SHA-256 pour $file : installation refusée."
  (cd "$TMP" && sha256sum -c - <<<"$line" >/dev/null) || die "Somme SHA-256 incorrecte : installation refusée."
  ok "Somme SHA-256 vérifiée"

  local listing
  listing=$(tar -tzf "$TMP/$file") || die "Archive illisible."
  if grep -qE '^/|(^|/)\.\.(/|$)' <<<"$listing"; then die "Archive refusée : chemins dangereux."; fi

  if [[ ! -d $DIR ]]; then mkdir -p "$DIR"; CREATED_DIR=1; fi
  chmod 755 "$DIR"
  STAGING="$DIR/app.install"
  mkdir "$STAGING"
  tar -xzf "$TMP/$file" -C "$STAGING" --strip-components=1 --no-same-owner
  [[ -f $STAGING/package.json ]] || die "Archive inattendue : package.json absent."
  ok "Archive extraite"
}

write_env() {
  local f="$STAGING/.env"
  (
    umask 077
    {
      echo "# Généré par scripts/install.sh — toutes les options : .env.example"
      if agent; then
        echo "OLOGICOS_ROLE=$ROLE"
        if [[ $ROLE == secondary ]]; then echo "$([[ $MODE == docker ]] && echo OLOGICOS_PORT || echo PORT)=$PORT"; fi
        printf "OLOGICOS_MASTER_URL='%s'\n" "$MASTER_URL"
        [[ -z $MASTER_FP ]] || printf "OLOGICOS_MASTER_FINGERPRINT='%s'\n" "$MASTER_FP"
        printf "OLOGICOS_ENROLL_TOKEN='%s'\n" "$ENROLL_TOKEN"
        if [[ $MODE == docker ]]; then echo "COMPOSE_PROJECT_NAME=ologicos-satellite"; else echo "NODE_ENV=production"; fi
        if [[ $MODE == pm2 ]]; then echo "UPDATER_RESTART=pm2"; echo "UPDATER_RESTART_TARGET=$SVC_NAME"; fi
      elif [[ $MODE == docker ]]; then
        echo "COMPOSE_PROJECT_NAME=ologicos"
        echo "OLOGICOS_PORT=$PORT"
      else
        echo "NODE_ENV=production"
        echo "PORT=$PORT"
        if [[ $MODE == pm2 ]]; then
          echo "UPDATER_RESTART=pm2"
          echo "UPDATER_RESTART_TARGET=ologicos"
        fi
      fi
      if [[ -n $MONGO_URI_OPT ]]; then printf "MONGO_URI='%s'\n" "$MONGO_URI_OPT"; fi
    } > "$f"
  )
}

# Compilation complète dans $STAGING (interface comprise). Modules optionnels présents : le lockfile ne les couvre pas.
build_with_frontend() {
  ( cd "$STAGING" || exit 1
    if compgen -G 'modules-*/*/package.json' >/dev/null; then as_user npm install --no-save --include=dev --no-audit --no-fund
    else as_user npm ci --include=dev --no-audit --no-fund; fi && as_user npm run build ) || return 1
  ( cd "$STAGING" && as_user npm prune --omit=dev --no-save --no-audit --no-fund ) || warn "npm prune ignoré"
  [[ -f $STAGING/core/frontend/dist/index.html ]]
}

build_local() {
  step "Compilation (quelques minutes)"
  if ! id -u "$SVC_USER" >/dev/null 2>&1; then
    useradd --system --home-dir "$DIR" --no-create-home --shell /usr/sbin/nologin "$SVC_USER"
    ok "Utilisateur système $SVC_USER créé"
  fi
  chown -R "$SVC_USER:" "$DIR"
  as_user node --version >/dev/null || die "L'utilisateur $SVC_USER ne peut pas exécuter $(command -v node) (Node installé par nvm ?). Installez Node.js pour tout le système."
  ( cd "$STAGING"
    if [[ $ROLE == satellite ]]; then # sans interface web
      as_user npm ci -w @ologicos/backend -w @ologicos/shared --include-workspace-root --omit=dev --no-audit --no-fund
    else
      as_user npm ci --include=dev --no-audit --no-fund
      as_user npm run build
    fi ) || die "La compilation a échoué (voir les messages ci-dessus)."
  if [[ $ROLE != satellite ]]; then
    ( cd "$STAGING"; as_user npm prune --omit=dev --no-audit --no-fund ) || warn "npm prune ignoré"
    [[ -f $STAGING/core/frontend/dist/index.html ]] || die "La compilation n'a pas produit l'interface web."
  fi
  ok "Application compilée"
}

commit_app() {
  mv -T "$STAGING" "$APP"
  STAGING=""
  CREATED_DIR=0
}

start_systemd() {
  step "Service systemd"
  cat > /etc/systemd/system/$SVC_NAME.service <<EOF
[Unit]
Description=OlogicOS ($ROLE)
After=network-online.target mongod.service
Wants=network-online.target

[Service]
Type=simple
User=$SVC_USER
WorkingDirectory=$APP
# Modules « serveur » (FTP 21, SFTP 22, SMB 445, web 80/443…) : l'utilisateur non-root doit pouvoir ouvrir les ports < 1024.
AmbientCapabilities=CAP_NET_BIND_SERVICE
Environment=NODE_ENV=production
ExecStart=$(command -v node) --env-file-if-exists=$APP/.env core/backend/src/server.js
Restart=always
# Requis pour les mises à jour automatiques : le chien de garde de rollback doit survivre au redémarrage du service.
KillMode=process
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  # restart (et non « enable --now ») : un processus déjà actif ou relancé par une installation précédente ne relit pas le nouveau .env.
  systemctl enable "$SVC_NAME"
  systemctl restart "$SVC_NAME"
  ok "Service $SVC_NAME activé"
}

# Modules « serveur » (FTP 21, SFTP 22, web 80/443…) sous PM2 : pas de capacité ambiante comme avec systemd. On abaisse le premier port
# non privilégié (réglage système, qui survit aux mises à jour de Node.js, contrairement à « setcap » sur son binaire).
allow_low_ports() {
  local cur
  cur=$(sysctl -n net.ipv4.ip_unprivileged_port_start 2>/dev/null) || cur=""
  if [[ $cur =~ ^[0-9]+$ ]] && ((cur <= 21)); then return 0; fi
  if sysctl -q -w net.ipv4.ip_unprivileged_port_start=21 2>/dev/null \
    && echo 'net.ipv4.ip_unprivileged_port_start=21' > /etc/sysctl.d/50-ologicos-ports.conf; then
    ok "Ports à partir de 21 ouverts aux processus non-root (/etc/sysctl.d/50-ologicos-ports.conf)"
  else
    warn "Ports < 1024 (FTP 21, web 80/443…) non autorisés : réglez net.ipv4.ip_unprivileged_port_start=21 sur cette machine."
  fi
}

start_pm2() {
  step "PM2"
  allow_low_ports
  ( cd "$APP"
    # PM2 lance node directement : en mode par défaut, argv[1] serait le conteneur de PM2 et server.js ne démarrerait pas.
    as_user pm2 start "$(command -v node)" --name "$SVC_NAME" --interpreter none --cwd "$APP" \
      -- "--env-file-if-exists=$APP/.env" core/backend/src/server.js
    as_user pm2 save ) || die "Démarrage PM2 échoué."
  pm2 startup systemd -u "$SVC_USER" --hp "$DIR" </dev/null || warn "Démarrage automatique non configuré : lancez « pm2 startup systemd -u $SVC_USER --hp $DIR »."
  ok "Application démarrée par PM2 (utilisateur $SVC_USER)"
}

start_docker() {
  step "Construction et démarrage des conteneurs (quelques minutes)"
  if agent; then
    ( cd "$APP"; OLOGICOS_MASTER_URL="$MASTER_URL" OLOGICOS_MASTER_FINGERPRINT="$MASTER_FP" OLOGICOS_ENROLL_TOKEN="$ENROLL_TOKEN" docker compose $(compose_files) up -d --build </dev/null ) || die "docker compose a échoué. Après correction : cd $APP && docker compose $(compose_files) up -d --build"
  else
    ( cd "$APP"; docker compose up -d --build </dev/null ) || die "docker compose a échoué. Après correction : cd $APP && docker compose up -d --build"
  fi
  ok "Conteneurs démarrés"
}

# Satellite : pas de port local ; l'enrôlement réussi se voit au jeton de session écrit dans data/secrets/satellite.json.
wait_enrolled() {
  step "Enrôlement auprès de la console maître"
  local i ok_=0
  for ((i = 0; i < 45; i++)); do
    if [[ $MODE == docker ]]; then
      (cd "$APP" && docker compose $(compose_files) exec -T satellite test -s /data/ologicos/secrets/satellite.json) >/dev/null 2>&1 </dev/null && ok_=1
    elif [[ -s $APP/data/secrets/satellite.json ]]; then ok_=1; fi
    [[ $ok_ -eq 1 ]] && break
    sleep 2
  done
  [[ $ok_ -eq 1 ]] || return 1
  # Le jeton d'enrôlement est consommé : on ne le garde pas sur le disque.
  if [[ $MODE != docker ]]; then sed -i '/^OLOGICOS_ENROLL_TOKEN=/d' "$APP/.env"; fi
  ok "Satellite enrôlé : il apparaît « en ligne » dans la console maître"
}

wait_health() {
  step "Contrôle de santé"
  local i
  for ((i = 0; i < 60; i++)); do
    if curl -fsS --noproxy '*' -m 3 "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
      ok "OlogicOS répond sur le port $PORT"; return 0
    fi
    sleep 2
  done
  return 1
}

summary() {
  local ip token="" logs restart keys
  ip=$(hostname -I 2>/dev/null | awk '{print $1}') || true
  case $MODE in
    docker)
      if agent; then logs="cd $APP && docker compose $(compose_files) logs -f satellite"; restart="cd $APP && docker compose $(compose_files) restart"
      else logs="cd $APP && docker compose logs -f ologicos"; restart="cd $APP && docker compose restart"; fi
      keys="volume Docker ologicos_ologicos_data (secrets/keys.json)"
      token=$( (cd "$APP" && docker compose exec -T ologicos cat /data/ologicos/secrets/setup-token) 2>/dev/null </dev/null ) || token="" ;;
    systemd)
      logs="journalctl -u $SVC_NAME -f"
      restart="systemctl restart $SVC_NAME"
      keys="$APP/data/secrets/keys.json" ;;
    pm2)
      local run="runuser -u $SVC_USER -- env HOME=$DIR PM2_HOME=$DIR/.pm2 pm2"
      logs="$run logs ologicos"
      restart="$run restart ologicos"
      keys="$APP/data/secrets/keys.json" ;;
  esac
  if [[ $MODE != docker && -r $APP/data/secrets/setup-token ]]; then token=$(<"$APP/data/secrets/setup-token"); fi

  if agent; then
    if [[ $FAILED -eq 1 ]]; then printf '\n%s%sSatellite OlogicOS %s installé, mais pas encore enrôlé.%s\n\n' "$B" "$Y" "$VERSION" "$N"
    else printf '\n%s%sSatellite OlogicOS %s installé et enrôlé.%s\n\n' "$B" "$G" "$VERSION" "$N"; fi
    printf '  Console maître       %s\n  Journaux             %s\n  Redémarrer           %s\n' "$MASTER_URL" "$logs" "$restart"
    printf '\n  %sÀ sauvegarder :%s %s\n  (contient le jeton de session du satellite ; en cas de perte, régénérez un jeton dans la console.)\n\n' "$Y" "$N" "${keys/keys.json/satellite.json}"
    if [[ $ROLE == secondary ]]; then printf '  Étape suivante : dans la console maître, Paramètres système → Satellites → « Désigner maître secondaire ».\n  Ouvrez ensuite les ports %s (interface) et 3001 (satellites) vers cette machine.\n\n' "$PORT"; fi
    return 0
  fi
  printf '\n%s%sOlogicOS %s est installé.%s\n\n' "$B" "$G" "$VERSION" "$N"
  printf '  Ouvrir               http://%s:%s\n' "${ip:-localhost}" "$PORT"
  if [[ -n $token ]]; then
    printf "  Jeton d'installation %s\n" "$token"
  elif [[ $MODE == docker ]]; then
    printf "  Jeton d'installation cd %s && docker compose logs ologicos | grep -i jeton\n" "$APP"
  else
    printf "  Jeton d'installation %s/data/secrets/setup-token\n" "$APP"
  fi
  printf '  Journaux             %s\n' "$logs"
  printf '  Redémarrer           %s\n' "$restart"
  printf '\n  %sÀ sauvegarder :%s %s\n  Sans cette clé, les secrets enregistrés en base sont irrécupérables.\n\n' "$Y" "$N" "$keys"
}

cleanup() {
  local rc=$?
  show_deferred
  if [[ -n $TMP ]]; then rm -rf -- "$TMP"; fi
  # Échec avant la mise en place de l'application : on retire uniquement ce que ce script a extrait.
  if [[ -n $STAGING && -d $STAGING ]]; then
    rm -rf -- "$STAGING" "$DIR/.npm"
    if [[ $CREATED_DIR -eq 1 ]]; then rmdir -- "$DIR" 2>/dev/null || true; fi
  fi
  exit "$rc"
}

# ---------------------------------------------------------------- Conversion satellite → maître secondaire
# Codes de sortie lus par la console (satellites/deploy.js) : 20 autre machine, 21 installation introuvable, 22 Node.js, 23 port occupé,
# 24 échec suivi d'un retour arrière, 25 installation non convertible.
die_code() { local c=$1; shift; printf '  %s✗ %s%s\n' "$R" "$*" "$N" >&2; exit "$c"; }
CV_OLD=""      # ancienne application, gardée jusqu'au succès (contient les données en cas d'interruption précoce)
CV_SWAPPING=0  # 1 : une interruption doit déclencher le retour arrière
CV_BUILDS=0    # 1 : build de modules Docker mis de côté
CV_KEEP=(data backups)

env_get() { sed -n "s/^$2=//p" "$1" | tail -n 1 | tr -d "'\""; }
env_set() { # fichier clé valeur ; droits et propriétaire conservés
  sed -i "/^$2=/d" "$1"
  if [[ -s $1 && -n $(tail -c 1 "$1") ]]; then echo >> "$1"; fi
  printf '%s=%s\n' "$2" "$3" >> "$1"
}
sat_compose() { # dossier rôle arguments…
  local d=$1 ROLE=$2; shift 2
  # Le rôle vient des fichiers Compose, le reste de .env.
  ( cd "$d" && docker compose $(compose_files) "$@" ) </dev/null
}

cv_detect() {
  SVC_NAME="ologicos-satellite"
  local wd="" node_bin=""
  if have systemctl; then wd=$(systemctl show "$SVC_NAME.service" -p WorkingDirectory --value 2>/dev/null) || wd=""; fi
  if [[ -n $wd && -f $wd/.env && ( $DIR_SET -eq 0 || $wd == "$DIR/app" ) ]]; then
    MODE=systemd; APP=$wd
    SVC_USER=$(systemctl show "$SVC_NAME.service" -p User --value)
    # Le service garde son propre Node.js : c'est lui qui doit être assez récent.
    node_bin=$(systemctl show "$SVC_NAME.service" -p ExecStart --value | sed -n 's/.*path=\([^ ;]*\).*/\1/p' | head -n 1)
    if [[ -x $node_bin ]]; then PATH="$(dirname "$node_bin"):$PATH"; export PATH; hash -r; fi
  else
    APP="$DIR/app"
    if [[ ! -f $APP/.env && $DIR_SET -eq 0 ]] && have docker; then
      wd=$(docker ps -a --filter label=com.docker.compose.project=ologicos-satellite --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | head -n 1) || wd=""
      if [[ -n $wd ]]; then APP=$wd; fi
    fi
    if [[ ! -f $APP/.env ]]; then
      if have docker && docker ps -a --format '{{.Names}}' 2>/dev/null | grep -qx ologicos-satellite; then
        die_code 25 "Ce satellite est un conteneur déployé par l'API Docker : il ne peut pas être converti. Installez un maître secondaire avec --role secondary."
      fi
      die_code 21 "Aucun satellite installé par install.sh n'a été trouvé (précisez --dir s'il n'est pas dans $DIR)."
    fi
    if [[ $(env_get "$APP/.env" COMPOSE_PROJECT_NAME) == ologicos-satellite ]]; then MODE=docker
    elif [[ $(env_get "$APP/.env" UPDATER_RESTART) == pm2 ]]; then MODE=pm2; SVC_USER=$(stat -c %U "$APP")
    else die_code 25 "Installation non reconnue dans $APP (ni systemd, ni PM2, ni Docker Compose)."; fi
  fi
  [[ $APP =~ ^/[A-Za-z0-9._/-]+/app$ ]] || die_code 25 "Dossier d'installation non pris en charge : $APP"
  DIR=${APP%/app}
}

# Identifiant du satellite installé, extrait du jeton de session (dont le secret n'est jamais affiché).
cv_installed_id() {
  if [[ $MODE == docker ]]; then sat_compose "$APP" satellite exec -T satellite grep -oE 'olsat_[A-Za-z0-9]+[.]' /data/ologicos/secrets/satellite.json 2>/dev/null
  else grep -oE 'olsat_[A-Za-z0-9]+[.]' "$APP/data/secrets/satellite.json" 2>/dev/null; fi | head -n 1 | sed -e 's/^olsat_//' -e 's/[.]$//'
}

cv_stop() {
  case $MODE in
    systemd) systemctl stop "$SVC_NAME" ;;
    pm2) as_user pm2 stop "$SVC_NAME" ;;
    docker) sat_compose "$APP" "$1" stop ;;
  esac >/dev/null
}
cv_start() {
  case $MODE in
    systemd) systemctl start "$SVC_NAME" ;;
    pm2) as_user pm2 restart "$SVC_NAME" ;;
    docker) sat_compose "$APP" "$1" up -d ;;
  esac >/dev/null
}

cv_health() {
  if [[ $MODE == docker ]]; then sat_compose "$APP" "$1" exec -T satellite cat /data/ologicos/health.json 2>/dev/null
  else cat "$APP/data/health.json" 2>/dev/null; fi
}
# Connecté au maître, d'après un état écrit APRÈS le redémarrage, deux fois de suite (un démarrage qui retombe aussitôt ne suffit pas).
cv_wait() { # rôle époque
  local i h at good=0
  for ((i = 0; i < 30; i++)); do
    sleep "${OLOGICOS_CONVERT_POLL_S:-6}"
    h=$(cv_health "$1") || h=""
    at=$(sed -n 's/.*"at":"\([^"]*\)".*/\1/p' <<<"$h"); at=$(date -d "${at:-1970-01-01}" +%s 2>/dev/null) || at=0
    if [[ $h == *'"connected":true'* ]] && ((at >= $2 && at >= $(date +%s) - 20)); then good=$((good + 1)); else good=0; fi
    if [[ $good -ge 2 ]]; then return 0; fi
  done
  return 1
}

# Le build de modules d'un satellite Docker ne contient pas l'interface : on repart de l'image, le maître renvoie ensuite les modules.
cv_builds() { # dossier rôle source destination
  sat_compose "$1" "$2" run --rm --no-deps -T --entrypoint sh satellite -c "if [ -f /srv/ologicos/$3 ]; then mv -f /srv/ologicos/$3 /srv/ologicos/$4; fi" >/dev/null 2>&1
}

cv_move_data() { # de vers
  local d
  for d in "${CV_KEEP[@]}"; do
    if [[ -e $1/$d && ! -e $2/$d ]]; then mv -T "$1/$d" "$2/$d" || return 1; fi
  done
}

cv_rollback() {
  set +e
  warn "Échec : retour à l'installation précédente…"
  if [[ -d $CV_OLD ]]; then
    if [[ -d $APP ]]; then
      cv_stop secondary
      cv_move_data "$APP" "$CV_OLD" || { warn "Données non remises en place : elles sont dans $APP, l'ancienne application dans $CV_OLD."; return 1; }
      rm -rf -- "$APP.failed"; mv -T "$APP" "$APP.failed"
    fi
    mv -T "$CV_OLD" "$APP" || { warn "L'ancienne application est restée dans $CV_OLD."; return 1; }
    rm -rf -- "$APP.failed"
  fi
  if [[ $CV_BUILDS -eq 1 ]]; then cv_builds "$APP" satellite active.json.satellite active.json || warn "Build de modules non rétabli : le maître renverra les modules."; fi
  cv_start satellite || { warn "Le satellite n'a pas redémarré : relancez-le à la main."; return 1; }
  ok "Installation précédente rétablie"
}

cv_cleanup() {
  local rc=$?
  trap - EXIT; trap '' HUP INT TERM PIPE
  if [[ $CV_SWAPPING -eq 1 ]]; then CV_SWAPPING=0; cv_rollback; rc=24; fi
  if [[ -n $STAGING && -d $STAGING ]]; then rm -rf -- "$STAGING"; fi
  if [[ -n $TMP ]]; then rm -rf -- "$TMP"; fi
  exit "$rc"
}

convert_secondary() {
  printf '%sConversion du satellite en maître secondaire%s\n' "$B" "$N"
  [[ $SAT_ID =~ ^[A-Za-z0-9]{1,64}$ ]] || die "--convert-secondary exige --satellite-id <id> (affiché par la console maître)."
  [[ $PORT =~ ^[0-9]{1,5}$ ]] && ((10#$PORT >= 1 && 10#$PORT <= 65535)) || die "Port invalide : $PORT"
  PORT=$((10#$PORT)); DIR=${DIR%/}
  [[ $DIR =~ ^/[A-Za-z0-9._/-]+$ && "/$DIR/" != *"/../"* ]] || die "--dir doit être un chemin absolu, sans espace ni « .. »."
  [[ $(uname -s) == Linux ]] || die "La conversion ne fonctionne que sous Linux."
  [[ $DRY_RUN -eq 1 || $(id -u) -eq 0 ]] || die "Lancez ce script en root (sudo)."

  step "Vérifications"
  cv_detect
  local role id t0 version source_version
  role=$(env_get "$APP/.env" OLOGICOS_ROLE)
  [[ $role == satellite || $role == secondary ]] || die_code 25 "L'installation de $APP n'est pas un satellite."
  id=$(cv_installed_id) || id=""
  [[ -n $id ]] || die_code 21 "Satellite non enrôlé ou arrêté : son identité est illisible."
  [[ $id == "$SAT_ID" ]] || die_code 20 "Cette machine porte un autre satellite que celui demandé. Rien n'a été modifié."
  if [[ $role == secondary ]]; then ok "Ce satellite est déjà installé avec le rôle « secondary » : rien à faire."; return 0; fi
  ROLE=secondary; CV_OLD="$APP.before-secondary"
  [[ ! -e $CV_OLD ]] || die "$CV_OLD existe (conversion précédente interrompue ?) : vérifiez son contenu avant de recommencer. Rien n'a été modifié."
  [[ -z $(find "$APP.staging" -maxdepth 0 -mmin -30 2>/dev/null) ]] || die "Une mise à jour de ce satellite est en cours : recommencez ensuite."
  if [[ $MODE == docker ]]; then docker compose version >/dev/null 2>&1 || die_code 25 "Docker Compose v2 est requis."
  else
    [[ $SVC_USER =~ ^[a-z_][a-z0-9_-]*$ && $SVC_USER != root ]] || die_code 25 "Utilisateur du service non pris en charge."
    node_ok || die_code 22 "Un maître secondaire exige Node.js 22.15 ou plus récent (trouvé : $(node -v 2>/dev/null || echo aucun)). Mettez-le à jour, redémarrez le satellite, puis recommencez."
  fi
  local p channel; channel=$(env_get "$APP/.env" OLOGICOS_SATELLITE_PORT); channel=${channel:-3001}
  [[ $channel =~ ^[0-9]{1,5}$ && $channel -ne $PORT ]] || die "Le port $PORT est réservé au canal des satellites : choisissez-en un autre avec --port."
  for p in "$PORT" "$channel"; do if port_busy "$p"; then die_code 23 "Le port $p est déjà utilisé sur cette machine."; fi; done
  [[ $(df -Pk "$DIR" | awk 'NR==2 { print $4 }') -ge 2000000 ]] || die "Il faut au moins 2 Go libres dans $DIR."
  ok "Satellite $id trouvé dans $APP (mode $MODE), port $PORT libre"

  if [[ $DRY_RUN -eq 1 ]]; then
    printf '\n  [dry-run] préparer une copie avec l'\''interface, puis basculer %s (rôle secondary, port %s), données conservées.\n  Rien n'\''a été modifié.\n' "$APP" "$PORT"
    return 0
  fi

  trap cv_cleanup EXIT
  trap 'exit 1' HUP INT TERM
  trap '' PIPE # session SSH coupée : l'écriture échoue et le retour arrière s'exécute, au lieu d'un arrêt brutal
  TMP=$(mktemp -d)

  # 1. Préparation, satellite toujours en service.
  source_version=$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$APP/package.json" | head -n 1); version=$source_version
  if [[ $MODE == docker ]]; then # conteneur mis à jour par le maître : les sources du dossier peuvent être plus anciennes que lui
    version=$(sat_compose "$APP" satellite exec -T satellite sed -n 's/^  "version": "\([^"]*\)".*/\1/p' /app/package.json 2>/dev/null | head -n 1) || version=""
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z.-]+)?$ ]] || die "Version du conteneur illisible."
  fi
  rm -rf -- "$DIR/app.install"
  if [[ $version != "$source_version" ]]; then VERSION="v$version"; download_release
  else
    step "Copie de l'application $version"
    STAGING="$DIR/app.install"; mkdir "$STAGING"
    tar -C "$APP" --exclude=./data --exclude=./backups --exclude=./core/frontend/dist --exclude=node_modules -cf - . | tar -C "$STAGING" -xpf -
  fi
  cp -p "$APP/.env" "$STAGING/.env"
  env_set "$STAGING/.env" OLOGICOS_ROLE secondary
  env_set "$STAGING/.env" "$([[ $MODE == docker ]] && echo OLOGICOS_PORT || echo PORT)" "$PORT"
  if [[ $MODE == docker ]]; then
    step "Construction de l'image (quelques minutes)"
    sat_compose "$STAGING" secondary build || die "La construction de l'image a échoué. Le satellite n'a pas été modifié."
  else
    step "Compilation de l'interface (quelques minutes)"
    chown -R "$SVC_USER:" "$STAGING"
    build_with_frontend || die "La compilation a échoué. Le satellite n'a pas été modifié."
  fi
  ok "Nouvelle application prête"

  # 2. Bascule : à partir d'ici, tout échec ramène l'installation précédente.
  step "Bascule (coupure brève)"
  CV_SWAPPING=1
  cv_stop satellite
  mv -T "$APP" "$CV_OLD"
  mv -T "$STAGING" "$APP"; STAGING=""
  cv_move_data "$CV_OLD" "$APP"
  if [[ $MODE == docker ]]; then CV_BUILDS=1; cv_builds "$APP" satellite active.json active.json.satellite; fi
  t0=$(date +%s)
  cv_start secondary
  ok "Service redémarré avec le rôle « secondary »"

  step "Reconnexion au maître"
  cv_wait secondary "$t0" || { warn "Le satellite ne s'est pas reconnecté au maître."; exit 24; }
  CV_SWAPPING=0
  rm -rf -- "$CV_OLD" || warn "$CV_OLD n'a pas pu être supprimé entièrement."
  ok "Satellite converti et reconnecté"
  printf '\n  Étape suivante : console maître, Paramètres système → Satellites → « Désigner maître secondaire ».\n  Ouvrez les ports %s (interface) et %s (satellites) vers cette machine.\n\n' "$PORT" "$channel"
}

main() {
  parse_args "$@"
  if [[ $CONVERT -eq 1 ]]; then convert_secondary; return; fi
  [[ -z $SAT_ID ]] || die "--satellite-id ne vaut qu'avec --convert-secondary."
  printf '%sInstallation d'\''OlogicOS%s\n' "$B" "$N"
  choose_mode
  validate_args
  preflight
  resolve_version

  if [[ $DRY_RUN -eq 0 ]]; then
    TMP=$(mktemp -d)
    trap cleanup EXIT
  fi

  if [[ $MODE == docker ]]; then
    ensure_docker
  else
    ensure_node
    if [[ $MODE == pm2 ]]; then ensure_pm2; fi
    if [[ $ROLE == master ]]; then ensure_mongo; fi
    ensure_smbclient
    ensure_ipmitool
    if [[ $ROLE != satellite ]]; then ensure_mongo_tools; fi
  fi

  if [[ $DRY_RUN -eq 1 ]]; then
    step "[dry-run] Étapes suivantes"
    echo "  - télécharger OlogicOS-${VERSION#v}.tar.gz depuis github.com/$REPO et vérifier son SHA-256"
    echo "  - installer dans $APP et écrire $APP/.env (0600)"
    case $MODE in
      docker)  echo "  - docker compose up -d --build (projet « ologicos », port $PORT)" ;;
      systemd) echo "  - npm ci + npm run build sous l'utilisateur $SVC_USER"
               echo "  - créer et activer /etc/systemd/system/ologicos.service" ;;
      pm2)     echo "  - npm ci + npm run build sous l'utilisateur $SVC_USER"
               echo "  - pm2 start + pm2 save + pm2 startup systemd -u $SVC_USER" ;;
    esac
    if agent; then echo "  - attendre l'enrôlement auprès de $MASTER_URL $([[ $ROLE == secondary ]] && echo "(ports $PORT et 3001 après désignation dans la console)" || echo '(aucun port local)')"; else echo "  - attendre http://127.0.0.1:$PORT/api/health"; fi
    printf '\nRien n'\''a été modifié.\n'
    return 0
  fi

  download_release
  write_env
  if [[ $MODE != docker ]]; then build_local; fi
  commit_app
  if [[ $MODE != docker ]]; then chown "$SVC_USER:" "$APP/.env"; fi
  # L'application est en place : un échec à partir d'ici n'empêche pas d'afficher le résumé.
  local start retry rc
  case $MODE in
    docker) start=start_docker; retry="cd $APP && docker compose$(agent && echo " $(compose_files)") up -d --build" ;;
    systemd) start=start_systemd; retry="systemctl restart $SVC_NAME (journal : journalctl -u $SVC_NAME)" ;;
    pm2) start=start_pm2; retry="relancez pm2 start sous l'utilisateur $SVC_USER (voir INSTALL.md)" ;;
  esac
  set +e
  ( set -e; "$start" )
  rc=$?
  set -e
  if [[ $rc -ne 0 ]]; then
    FAILED=1
    defer "Le démarrage a échoué (voir les messages ci-dessus). Après correction : $retry"
  elif agent; then
    wait_enrolled || { FAILED=1; defer "Satellite installé mais non enrôlé après 90 s : vérifiez l'URL du maître, le jeton (usage unique, régénérable dans la console) et les journaux du service."; }
  else
    wait_health || { FAILED=1; defer "OlogicOS est installé mais ne répond pas sur le port $PORT après 2 minutes : consultez les journaux du service."; }
  fi
  summary
  return "$FAILED"
}

# Tout est dans des fonctions : un téléchargement tronqué (curl | bash) n'exécute rien.
main "$@"
