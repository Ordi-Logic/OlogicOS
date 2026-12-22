// Chargement paresseux : le SDK d'un driver n'est importé que si une instance de ce driver est utilisée.
export const DRIVER_LOADERS = {
  discord: () => import('./discord.js'), slack: () => import('./slack.js'), gotify: () => import('./gotify.js'), ntfy: () => import('./ntfy.js'),
  telegram: () => import('./telegram.js'), webhook: () => import('./webhook.js'), 'voip-ms-bridge': () => import('./voip-ms-bridge.js'),
  smtp: () => import('./smtp.js'), resend: () => import('./resend.js'), mailgun: () => import('./mailgun.js'),
  gridfs: () => import('./gridfs.js'), 'local-fs': () => import('./local-fs.js'), s3: () => import('./s3.js'), 'google-drive': () => import('./google-drive.js'), sftp: () => import('./sftp.js'),
};
