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

## Despliegue en el droplet de DigitalOcean (Ubuntu)

Se asume que entras por SSH como un usuario con `sudo`.

### 1. Instalar Node.js 20 o superior, nginx y pm2

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx
sudo npm install -g pm2
node -v   # debe mostrar v22.x
```

### 2. Subir el proyecto

Desde tu PC (PowerShell), en la carpeta que contiene `tutor-socratico`:

```powershell
scp -r tutor-socratico usuario@IP_DEL_DROPLET:~/
```

(No hace falta subir `node_modules` ni `.env`.)

### 3. Configurar e instalar

```bash
cd ~/tutor-socratico
cp .env.example .env
nano .env            # pega tu ANTHROPIC_API_KEY
chmod 600 .env
npm install
npm start            # prueba: debe decir "Tutor socrático en http://localhost:3000"
```

Detén la prueba con `Ctrl + C`.

### 4. Dejarlo corriendo siempre con pm2

```bash
pm2 start server.js --name tutor
pm2 save
pm2 startup          # ejecuta el comando que te muestre para que arranque al reiniciar
```

Comandos útiles: `pm2 logs tutor` (ver uso y errores), `pm2 restart tutor` (tras cambiar `prompt.js` o `.env`).

### 5. nginx y HTTPS

```bash
sudo cp deploy/nginx-tutor.conf /etc/nginx/sites-available/tutor
sudo nano /etc/nginx/sites-available/tutor     # pon tu dominio
sudo ln -s /etc/nginx/sites-available/tutor /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx

sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d tutor.tudominio.com
```

Si no tienes dominio, puedes entrar por `http://IP_DEL_DROPLET` usando `server_name _;` en la configuración, pero sin HTTPS.

Si el firewall `ufw` está activo: `sudo ufw allow 'Nginx Full'`.

## Ajustes frecuentes

- **Comportamiento del tutor:** edita `SYSTEM_PROMPT` en `prompt.js` y reinicia (`pm2 restart tutor`).
- **Costo:** cambia `MODEL` en `.env`. Opus 5.5 es el más capaz; Sonnet 5.5 y Haiku 5.5 son más baratos. El nivel `EFFORT` (`low`, `medium`, `high`) también influye en costo y tiempo de respuesta.
- **Límites:** `MESSAGES_PER_10_MIN`, `DAILY_LIMIT`, `MAX_TURNS` en `.env`. Si toda la clase entra desde el mismo laboratorio (misma IP pública), sube `MESSAGES_PER_10_MIN`.
- En la consola de Anthropic conviene fijar un **límite de gasto mensual** como protección adicional.

## Notas

- Las conversaciones viven en la memoria del servidor: si lo reinicias, se pierden (el estudiante verá un aviso y podrá empezar otra). Se borran solas tras 6 horas sin actividad.
- `pm2 logs tutor` muestra los tokens usados por mensaje (`cache_read` alto = la caché funciona y abarata).
