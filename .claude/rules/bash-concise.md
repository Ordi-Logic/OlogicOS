# Commandes Bash (économie de contexte)
- Limite toujours la sortie des commandes longues avec `| head -n 50`, `| tail -n 50` ou `--quiet` / `-q`.
- Utilise `git diff --stat` ou `git log -n 10 --oneline` avant d'afficher un diff complet.
- Pour les tests et builds, affiche uniquement le résumé ou les erreurs (`2>&1 | tail -n 40`).
- N'exécute jamais `cat` sur un fichier entier : utilise `Read` avec `offset`/`limit` ou `grep -n`.