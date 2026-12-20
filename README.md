# Tutor Socrático

Chat web en el que Claude actúa como tutor socrático: no da la respuesta, guía al estudiante con preguntas y pistas.

## Estructura

| Archivo | Qué hace |
|---|---|
| `prompt.js` | Las instrucciones del tutor, y las áreas, carreras y preguntas sugeridas de cada una. **Es lo que más vas a ajustar.** |
| `server.js` | Servidor Node.js: guarda la clave de API, las conversaciones (en memoria) y los límites de uso. |
| `public/` | La página del chat (HTML, CSS y JS, sin compilación). |
| `.env.example` | Plantilla de configuración. |
| `deploy/nginx-tutor.conf` | Configuración de nginx para el droplet. |
| `.github/workflows/deploy.yml` | Despliegue automático al droplet en cada push a `main`. |

## Despliegue en el droplet (GitHub Actions)

Cada `git push` a `main` publica el tutor en el droplet de forma automática: `.github/workflows/deploy.yml` copia los archivos por SSH a `/var/www/tutor`, instala dependencias y reinicia la app con pm2. También se puede lanzar a mano desde la pestaña **Actions** de GitHub (botón *Run workflow*).

### Preparación (una sola vez)

**En GitHub** (Settings → Secrets and variables → Actions):

| Secreto | Qué es |
|---|---|
| `DROPLET_HOST` | IP del droplet |
| `DEPLOY_SSH_KEY` | Llave privada autorizada para el usuario `franz` en el droplet |
| `DEPLOY_KNOWN_HOSTS` | Huella del droplet (`ssh-keyscan -t ed25519 IP_DEL_DROPLET`) |

**En el droplet** (como `franz`; requiere Node 20 o superior, nginx y pm2):

```bash
nano /var/www/tutor/.env        # copia de .env.example con tu ANTHROPIC_API_KEY
chmod 600 /var/www/tutor/.env
pm2 startup systemd             # ejecuta el comando sudo que te muestre
```

El `.env` vive solo en el servidor: los despliegues nunca lo tocan ni lo suben a GitHub.

### nginx y HTTPS (una sola vez)

```bash
sudo cp /var/www/tutor/deploy/nginx-tutor.conf /etc/nginx/sites-available/tutor
sudo nano /etc/nginx/sites-available/tutor     # pon tu subdominio en server_name
sudo ln -s /etc/nginx/sites-available/tutor /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d tutor.tudominio.com
```

Si el firewall `ufw` está activo: `sudo ufw allow 'Nginx Full'`.

### Comandos útiles en el droplet

- `pm2 status`: ver si el tutor está corriendo.
- `pm2 logs tutor`: ver el uso de tokens y los errores.
- `pm2 restart tutor`: aplicar cambios en `.env` (los cambios de código llegan con cada push).

Cada despliegue reinicia la app y las conversaciones abiertas se pierden: conviene publicar fuera del horario de clases.

## Ajustes frecuentes

- **Comportamiento del tutor:** edita `SYSTEM_PROMPT` en `prompt.js`, haz commit y push: el despliegue reinicia el tutor solo.
- **Costo:** cambia `MODEL` en `.env`. Opus 5.5 es el más capaz; Sonnet 5.5 y Haiku 5.5 son más baratos. El nivel `EFFORT` (`low`, `medium`, `high`) también influye en costo y tiempo de respuesta.
- **Límites:** `MESSAGES_PER_10_MIN`, `DAILY_LIMIT`, `MAX_TURNS` en `.env`. Si toda la clase entra desde el mismo laboratorio (misma IP pública), sube `MESSAGES_PER_10_MIN`.
- En la consola de Anthropic conviene fijar un **límite de gasto mensual** como protección adicional.

## Notas

- Las conversaciones viven en la memoria del servidor: si lo reinicias, se pierden (el estudiante verá un aviso y podrá empezar otra). Se borran solas tras 6 horas sin actividad.
- `pm2 logs tutor` muestra los tokens usados por mensaje (`cache_read` alto = la caché funciona y abarata).
