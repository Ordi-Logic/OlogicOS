// Chargement paresseux : le code (et le SDK) d'un pilote n'est importé que si un stockage de ce type est ouvert.
export const DRIVER_LOADERS = {
  local: () => import('./local.js'),
  sftp: () => import('./sftp.js'),
  s3: () => import('./s3.js'),
  gridfs: () => import('./gridfs.js'),
  'google-drive': () => import('./google-drive.js'),
  ftp: () => import('./ftp.js'),
  webdav: () => import('./webdav.js'),
  smb: () => import('./smb.js'),
  nfs: () => import('./nfs/index.js'),
};
