# VogtSonar Sul

Radar meteorológico em tempo real (Defesa Civil SC / SIFAP) com mapa, feixe de varredura, análise de ecos e chat regional.

## Baixar o app
Depois de configurado (passo abaixo), os arquivos ficam sempre neste endereço do seu repositório:

- **Celular Android:** `https://github.com/SEU-USUARIO/SEU-REPO/releases/latest/download/VogtSonar-Sul.apk`
- **Windows (instalador):** `.../releases/latest/download/VogtSonar-Sul-Instalador.exe`
- **Windows (sem instalar):** `.../releases/latest/download/VogtSonar-Sul-Portatil.exe`

No celular: abra o link, baixe o APK, toque nele e permita "instalar apps desconhecidos".
No Windows: se aparecer "O Windows protegeu o computador", clique em **Mais informações → Executar assim mesmo** (o app não tem assinatura paga da Microsoft).

## iPhone (versão web, sem custo da Apple)
O iPhone não instala APK. A versão web roda no Safari e pode ir para a Tela de Início como um app.

1. Em **render.com**, entre com a conta do GitHub (plano gratuito).
2. **New → Blueprint** → escolha este repositório → **Apply**. O arquivo `render.yaml` já tem tudo configurado.
3. Em ~5 min sai um endereço como `https://vogtsonar-sul.onrender.com`. Cada novo envio para `main` atualiza o site sozinho.
4. No iPhone: abra o endereço no **Safari** → botão **Compartilhar** → **Adicionar à Tela de Início**.

Plano gratuito: depois de 15 min sem ninguém usando, o servidor "dorme" e o primeiro acesso demora ~1 min.
Os avisos do INMET são buscados direto do iPhone (o INMET só atende acessos do Brasil).

## Como gerar (GitHub Actions — sem instalar nada)
1. Crie uma conta em github.com e um repositório novo (pode ser público).
2. Na página do repositório: **Add file → Upload files** e arraste **todo o conteúdo** desta pasta (incluindo a pasta `.github`). Clique em **Commit changes**.
3. Abra a aba **Actions**: o build "Gerar APK e app Windows" roda sozinho (~10 min).
4. Ao terminar, a aba **Releases** terá o APK e os .exe. A cada novo envio de arquivos, sai uma versão nova
   que instala por cima da anterior.

## Como funciona sem servidor
O APK e o app Windows buscam as imagens direto na Defesa Civil SC (`src/services/radarDirect.ts`) e
tornam o fundo preto transparente no próprio aparelho. Não é preciso publicar o `server.ts`.

- **Chat:** sem servidor, só funciona com Supabase. Rode `supabase-schema.sql` no seu projeto Supabase e
  adicione em **Settings → Secrets and variables → Actions** os secrets `VITE_SUPABASE_URL` e
  `VITE_SUPABASE_ANON_KEY`; o próximo build já sai com chat.
- **Usar um servidor próprio (opcional):** adicione o secret `VITE_API_BASE=https://seu-servidor` e o app passa a usar o backend.

## Rodar local (web + servidor)
```bash
npm install
npm run dev        # http://localhost:3000
npm run desktop    # app Windows/Electron local
```

## Limitações
- O alerta sonoro do radar só toca com o app aberto. Com o app **fechado**, o Android checa os alertas
  oficiais (Defesa Civil e INMET "Perigo"/"Grande perigo") a cada ~15 min e mostra notificação
  (`src/background/alertas.ts`). Na mesma rodada ele baixa a última varredura do radar de Chapecó e avisa
  quando há tempestade severa (núcleo ≥ 55 dBZ) na cidade do usuário ou a até 25 km dela
  (escolhida em detalhes do município → "Receber avisos desta cidade"; padrão Itapiranga). Todas as
  notificações (alertas oficiais, tempestade severa, salto de raios, chuva forte) são só dessa cidade (`src/background/tempestades.ts`). O horário exato depende da economia de bateria do aparelho; para avisos
  mais pontuais, deixe o VogtSonar Sul "sem restrição" em Configurações → Apps → Bateria.
- A chave de assinatura não fica no projeto. O build lê dois secrets do GitHub (Settings → Secrets and
  variables → Actions): `KEYSTORE_BASE64` (o arquivo da chave em base64) e `KEYSTORE_PASSWORD`. Sem eles o
  APK não é gerado. Guarde uma cópia da chave: sem ela, atualizações não instalam por cima.
