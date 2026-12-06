# 🧪 Bio-Match: A.I. Core

![HTML5](https://img.shields.io/badge/HTML5-E34F26?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/Tailwind_CSS-38B2AC?style=for-the-badge&logo=tailwind-css&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-323330?style=for-the-badge&logo=javascript&logoColor=F7DF1E)
![Node.js](https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![Gemini API](https://img.shields.io/badge/Google_Gemini-8E75B2?style=for-the-badge&logo=google&logoColor=white)

Aplicação web interativa e gamificada desenvolvida como projeto interdisciplinar (Biologia e Desenvolvimento de Sistemas). O objetivo é aumentar o engajamento dos alunos na revisão de conteúdos por meio de mecânicas de *time-pressure* e Inteligência Artificial generativa.

## 🚀 Arquitetura e Funcionalidades

* **Integração Server-Side com Gemini:** Servidor Node.js/Express (`server.js`) que expõe a rota `POST /api/gemini` usando `@google/genai`, fornecendo dicas pelo "Oráculo" e explicações automáticas de erros sem precisar digitar a chave na interface.
* **Client-Side Storage:** Utilização de `LocalStorage` para persistência das equipes, banco de questões e placar no navegador.
* **Audio Synthesis:** Implementação nativa da *Web Audio API* para geração procedural de efeitos sonoros (SFX) durante a partida.
* **Mecânica de Eustresse:** Temporizador assíncrono com alertas visuais e sonoros nos segundos finais.

## ⚙️ Como rodar localmente

1. Instale as dependências (requer Node.js 20+):
   ```bash
   npm install
   ```
2. Crie um arquivo `.env` na raiz com a sua chave do Gemini (use `.env.example` como base):
   ```env
   GEMINI_API_KEY=sua_chave_aqui
   PORT=3000
   ```
3. Inicie o servidor:
   ```bash
   GEMINI_API_KEY=sua_chave_aqui npm start
   ```
4. Acesse `http://localhost:3000`.

## ☁️ Como publicar online (Node.js)

Em plataformas como **Render**, **Railway** ou **Cloud Run** conectadas ao seu repositório no GitHub:

* **Build Command:** `npm install`
* **Start Command:** `npm start`
* **Variável de ambiente (Secret):** `GEMINI_API_KEY` = sua chave do Gemini