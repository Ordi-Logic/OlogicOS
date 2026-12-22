# OlogicOS — image unique : API + MCP + application web compilée (port 3000).
# Construction : docker build -t ologicos .   |   Usage courant : docker compose up -d

# --- 1. builder : compile le frontend (UI de tous les modules présents) ---
FROM node:22-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY core ./core
COPY modules ./modules
COPY modules-homelab ./modules-homelab
COPY modules-pro ./modules-pro
COPY modules-enterprise ./modules-enterprise
RUN npm ci && npm run build -w @ologicos/frontend

# --- 2. runtime : image légère, dépendances de production uniquement, utilisateur non-root ---
FROM node:22-slim AS runtime
ENV NODE_ENV=production DEPLOYMENT_MODE=docker OLOGICOS_DATA_DIR=/data/ologicos HOST=0.0.0.0 PORT=3000
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping iproute2 nmap libcap2-bin openssh-client curl ipmitool mariadb-client smbclient ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && setcap cap_net_raw,cap_net_admin+eip "$(command -v nmap)" \
    && setcap cap_net_bind_service+ep "$(command -v node)" \
    && useradd --system --create-home --uid 10001 --shell /usr/sbin/nologin ologicos \
    && mkdir -p /data/ologicos && chown -R ologicos:ologicos /data/ologicos
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/backend/package.json core/backend/
COPY core/frontend/package.json core/frontend/
COPY core/shared/package.json core/shared/
COPY modules ./modules
COPY modules-homelab ./modules-homelab
COPY modules-pro ./modules-pro
COPY modules-enterprise ./modules-enterprise
# Les modules déclarent leurs propres dépendances (@peculiar/x509, pdfkit, bson…) : leurs workspaces doivent aussi être installés,
# sinon le module est ignoré au démarrage (« Cannot find package »). Le frontend reste exclu (compilé dans le builder).
RUN set -e; W=""; for f in modules*/*/package.json; do W="$W -w $(dirname "$f")"; done; \
    npm ci --omit=dev -w @ologicos/backend -w @ologicos/shared $W --include-workspace-root
# Pas de « chown -R /app » : il récrit tout node_modules dans une couche de plus (minutes, aucune sortie). Les fichiers de l'appli sont
# lisibles par tous ; seuls le dossier racine et les copies qui suivent npm ci appartiennent à l'utilisateur non-root.
RUN chown ologicos:ologicos /app
COPY --chown=ologicos:ologicos core/backend ./core/backend
COPY --chown=ologicos:ologicos core/shared ./core/shared
COPY --chown=ologicos:ologicos --from=builder /app/core/frontend/dist ./core/frontend/dist
USER ologicos
VOLUME ["/data/ologicos"]
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "core/backend/src/server.js"]
