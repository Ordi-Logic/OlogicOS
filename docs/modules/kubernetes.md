# Module Kubernetes (édition entreprise)

Supervision et administration d'un cluster k3s, RKE2 ou compatible, par l'**API Kubernetes** seule : aucun agent, aucun binaire `kubectl` ou `helm`. Une instance = un cluster.

## Connexion
Collez le kubeconfig (contexte courant utilisé) et indiquez l'URL de l'API joignable depuis OlogicOS. Authentification par certificat client ou jeton. Plugins `exec` (EKS, GKE, AKS) et chemins de fichiers refusés ; `kubectl config view --raw --flatten` intègre les fichiers.

### Compte à moindre privilège (supervision seule)
Le kubeconfig de k3s est `cluster-admin`. Pour borner ce que le module peut faire, créez un compte de service en lecture et utilisez son jeton dans un kubeconfig :
```
kubectl create serviceaccount ologicos -n kube-system
kubectl create clusterrolebinding ologicos-view --clusterrole=view --serviceaccount=kube-system:ologicos
kubectl create clusterrole ologicos-nodes --verb=get,list --resource=nodes,persistentvolumes,namespaces,nodes.metrics.k8s.io,storageclasses.storage.k8s.io
kubectl create clusterrolebinding ologicos-nodes --clusterrole=ologicos-nodes --serviceaccount=kube-system:ologicos
kubectl create token ologicos -n kube-system --duration=8760h
```
Les lectures non autorisées sont ignorées par la collecte et signalées dans la vue d'ensemble. `view` ne donne pas accès aux Secrets, donc pas à Helm.

## Configuration d'instance
| Champ | Rôle |
| --- | --- |
| `apiUrl` | URL https de l'API ; la changer impose de coller de nouveau le kubeconfig |
| `kubeconfig` | Chiffré AES-256-GCM, jamais renvoyé |
| `ignoreSslErrors` | `false` par défaut |
| `readOnlyMode` | `true` par défaut : toute modification est refusée |
| `pollingIntervalSec`, `certWarnDays` | Collecte (≥ 10 s) et préavis d'expiration des identifiants |

## Fonctions
- **Collecte** : nœuds, pods, Deployments, StatefulSets, DaemonSets, CPU/mémoire (metrics-server). Statut `ok`, `degraded` ou `down`.
- **Alertes** (sur transition) : `down`, `node_not_ready`, `pod_failing`, `workload_degraded` (deux collectes de suite), `credential_expiring`.
- **Actions** : réplicas, redémarrage progressif, suppression de pod, cordon/drain/uncordon. Le drain passe par l'API d'éviction et respecte les PodDisruptionBudgets.
- **Logs** : 1000 lignes au plus, ou suivi en direct (3 flux par session, 60 min).
- **Console** (administrateur) : `/bin/bash` ou `/bin/sh`, 3 sessions par utilisateur, fermeture après 30 min d'inactivité. Ouverture et fermeture auditées ; la saisie n'est pas enregistrée.
- **YAML** (administrateur) : Server-Side Apply, ou remplacement de l'objet ouvert. 512 Kio et 50 documents au plus, simulation obligatoire.
- **Helm** (administrateur) : par la ressource `HelmChart` créée dans `kube-system`. Dépôts `https` publics ou `oci://` ; c'est le cluster qui télécharge le chart.
- **MCP** : 19 outils `kubernetes_*`, dont 11 en lecture. Aucun n'exécute de commande dans un pod ni ne renvoie de valeur de Secret.

## Droits
| Rôle | Accès |
| --- | --- |
| `viewer` | Inventaire (sans Secrets), état, releases Helm |
| `operator` | + logs, YAML en lecture (valeurs sensibles masquées), noms des Secrets, actions courantes |
| `admin` | + console, écriture YAML, suppression, Helm, révélation des Secrets (auditée) |

## Limites
- Releases créées par la commande `helm` et addons de k3s/RKE2 : lecture seule. Dépôts Helm privés : non pris en charge.
- Hors k3s/RKE2, l'écriture Helm demande le contrôleur `helm-controller`.
- Couvert par des tests contre un faux serveur d'API ; à valider sur un cluster réel.
