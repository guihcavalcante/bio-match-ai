# Bio-Match

[![Live Demo](https://img.shields.io/badge/Demo-GitHub_Pages-1B5E3F?style=for-the-badge&logo=githubpages&logoColor=white)](https://guihcavalcante.github.io/bio-match-ai/)
[![API](https://img.shields.io/badge/API-Render-46E3B7?style=for-the-badge&logo=render&logoColor=0E1110)](https://bio-match-ai.onrender.com/)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Firebase](https://img.shields.io/badge/Firebase-Firestore_%26_Auth-DD2C00?style=for-the-badge&logo=firebase&logoColor=white)](https://firebase.google.com/)
[![Gemini API](https://img.shields.io/badge/Google_Gemini-@google%2Fgenai-4285F4?style=for-the-badge&logo=google&logoColor=white)](https://ai.google.dev/)

Aplicação web interativa para revisão de **Biologia em sala de aula**, desenvolvida como projeto interdisciplinar de Biologia e Desenvolvimento de Sistemas. Combina duelos por equipes com cronômetro regressivo, placar ao vivo, banco de questões híbrido (nuvem + local) e orientações pedagógicas geradas por Inteligência Artificial.

---

## Principais recursos

### Arena de sala de aula
- **Preparação rápida:** escolha direta da coleção de questões e da equipe inicial em um clique, com painel dinâmico de resumo da rodada.
- **Modo foco e cronômetro:** barra de progresso contínua, controle de iniciar/pausar tempo e alertas sonoros sintetizados via *Web Audio API* (sem arquivos MP3 externos).
- **Sistema de pontuação:** `+10 pts` por acerto, `-5 pts` por erro, `-3 pts` ao consultar o Oráculo e `-10 pts` se o tempo esgotar, com ajuste manual (`-10` / `+10`) no placar.
- **Resumo final da rodada:** classificação automática ao término do baralho com indicação de equipe vencedora ou empate e opção de revanche rápida.

### Oráculo IA e explicação de erros
- **Integração segura no servidor:** o servidor Node.js/Express (`server.js`) expõe a rota `POST /api/gemini` usando o SDK oficial `@google/genai`, mantendo a chave `GEMINI_API_KEY` fora do navegador.
- **Pista guiada (Oráculo):** gera uma dica de raciocínio sem entregar a resposta certa.
- **Correção imediata:** quando uma equipe erra, a IA explica de forma objetiva o motivo do erro e por que o gabarito está correto.

### Banco de Questões híbrido (Portal Global + Local)
- **Área do Administrador (Firebase Auth + Firestore):** administradores autorizados entram com conta Google para publicar coleções e questões no **portal global**, ficando visíveis automaticamente para qualquer visitante.
- **Uso livre para visitantes:** mesmo sem login de administrador, qualquer pessoa pode criar suas próprias coleções, adicionar questões e editar equipes — tudo salvo localmente no navegador (`localStorage`).
- **Auditoria completa:** o banco exibe cada enunciado junto com as alternativas `A`, `B`, `C` e marcação explícita do gabarito.

### Configurações e acessibilidade
Acessíveis pelo botão de **engrenagem** no cabeçalho (com salvamento automático no navegador):
- **Aparência:** alternância instantânea entre **Tema Claro** (alta legibilidade em sala iluminada) e **Tema Escuro** (conforto visual em projetor).
- **Tempo por questão:** `15s`, `30s`, `45s` ou `60s`.
- **Leitura em projetor:** modo **Normal** ou **Ampliado** para leitura à distância.
- **Efeitos sonoros:** ativar ou silenciar os alertas de áudio.
- **Zerar placar:** reinício das pontuações com confirmação em duas etapas.

---

## Atalhos de teclado (Arena)

| Tecla | Ação |
| :--- | :--- |
| `A`, `B`, `C` ou `1`, `2`, `3` | Responder a alternativa correspondente |
| `Espaço` | Iniciar ou pausar o cronômetro |
| `N` | Avançar para a próxima questão |
| `Esc` | Fechar o painel de configurações |

---

## Estrutura do projeto

```text
.
├── index.html                   # Interface principal (Arena, Equipes, Banco, Admin e Configurações)
├── style.css                    # Sistema visual editorial com suporte a tema Claro/Escuro
├── script.js                    # Orquestração da interface, áudio, atalhos e estado do jogo
├── server.js                    # Servidor Express, proxy /api/gemini e CORS
├── firebase-applet-config.json  # Configuração pública do projeto Firebase
├── firestore.rules              # Regras de segurança do Firestore (leitura pública, escrita apenas Admin)
├── lib/
│   ├── game-logic.js            # Regras puras (pontuação, sorteio, validações, merge global/local, ranking)
│   ├── firebase-client.js       # Cliente Firebase Auth & Firestore no navegador
│   └── game-logic.test.js       # Testes unitários da lógica principal
└── firestore.rules.test.ts      # Testes automatizados das regras de segurança
```

---

## Como rodar localmente

### Pré-requisitos
- **Node.js 20+**
- Uma chave da **Google Gemini API** (opcional para testar a interface; necessária para o Oráculo e explicações da IA)

### Passo a passo

1. Clone o repositório e instale as dependências:
   ```bash
   git clone https://github.com/guihcavalcante/bio-match-ai.git
   cd bio-match-ai
   npm install
   ```

2. Configure as variáveis de ambiente tomando `.env.example` como referência:
   ```env
   GEMINI_API_KEY=sua_chave_aqui
   PORT=3000
   ALLOWED_ORIGINS=https://guihcavalcante.github.io
   ```

3. Inicie o servidor:
   ```bash
   GEMINI_API_KEY=sua_chave_aqui npm start
   ```

4. Abra `http://localhost:3000` no navegador.

---

## Scripts disponíveis

| Comando | Descrição |
| :--- | :--- |
| `npm start` / `npm run dev` | Inicia o servidor Express na porta `3000` (ou `PORT`) |
| `npm test` | Executa os testes unitários em `lib/game-logic.test.js` |
| `npm run lint` | Valida a sintaxe dos arquivos JS e aplica lint em `firestore.rules` |
| `npm run build` | Verifica a integridade sintática dos módulos do app |

---

## Arquitetura de deploy (Render + GitHub Pages)

O projeto funciona tanto em um único servidor Node.js quanto no modo híbrido usado em produção:

1. **Backend no Render (`https://bio-match-ai.onrender.com`):**
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Environment Variables:**
     - `GEMINI_API_KEY`: sua chave da API Gemini
     - `ALLOWED_ORIGINS`: `https://guihcavalcante.github.io` (opcional — a origem do GitHub Pages já vem liberada por padrão)
2. **Frontend estático no GitHub Pages (`https://guihcavalcante.github.io/bio-match-ai/`):**
   - Detecta automaticamente que está rodando em `*.github.io` e direciona as chamadas de IA para `https://bio-match-ai.onrender.com/api/gemini`.
   - Carrega o banco global diretamente do Firebase Firestore e mantém o fallback local no navegador.