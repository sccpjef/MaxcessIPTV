# MaxcessIPTV — Site Completo com Proxy CORS e Streaming

Projeto web completo do **MaxcessIPTV**, com servidor Node.js integrado que elimina os bloqueios de **CORS** e **HTTP/HTTPS (Conteúdo Misto)** do navegador.

## Recursos incluídos
- **Login Xtream Codes (`Usuário e senha`)**: conecta via API nativa (`player_api.php`) com fallback automático para M3U (`get.php`), separando **TV ao Vivo**, **Filmes (VOD)** e **Séries (com temporadas e episódios)**.
- **Link M3U / M3U8**: carrega listas remotas `http://` ou `https://` sem erro de CORS.
- **Arquivo local (`.m3u` / `.m3u8`)**: importação direta do dispositivo.
- **Proxy de Streaming (`/api/stream`)**:
  - Reescreve automaticamente playlists HLS (`.m3u8`) e seus segmentos para evitar bloqueio de conteúdo misto.
  - Suporta streaming contínuo MPEG-TS (`.ts`) ao vivo com desconexão automática ao trocar de canal (evita travar o limite de 1 tela do provedor).
  - Suporta `Range` (`206 Partial Content`) para avançar/voltar filmes MP4/VOD.
- **Player Dual Engine**:
  - **AVPlayer (HLS / Nativo)** via `hls.js` + player nativo.
  - **VLC Engine (MPEG-TS / Live)** via `mpegts.js` com baixa latência, além do botão para abrir no app **VLC externo (`vlc://`)**.
- **Armazenamento IndexedDB**: aguenta listas gigantes (dezenas de milhares de canais/filmes) sem travar o navegador.

---

## Como rodar no seu computador (2 minutos)
1. Instale o **Node.js 18+** (https://nodejs.org).
2. Extraia este arquivo `.zip` em uma pasta.
3. Abra o terminal dentro da pasta e execute:
   ```bash
   npm install
   npm start
   ```
4. Abra no navegador: `http://localhost:3000`

---

## Como publicar na internet de graça (Render.com)
1. Crie uma conta gratuita em **github.com** e envie os arquivos desta pasta para um repositório novo (pode ser privado).
2. Crie uma conta gratuita em **render.com**.
3. Clique em **New +** → **Web Service** → conecte o seu repositório.
4. O Render detectará automaticamente o Node.js:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
5. Clique em **Create Web Service**. Em 2 minutos seu site `https://seu-maxcess.onrender.com` estará no ar, funcionando no celular, PC e Smart TV sem bloqueio de CORS!
