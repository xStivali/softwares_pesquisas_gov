# Atlas — acervo compartilhado de licitações de tecnologia

Sistema interno com mapa geográfico do Brasil e cidades com licitações de software e serviços de tecnologia. Inclui login único da equipe, envio de PDFs, identificação local de metadados, revisão, situação e orientações de participação, além de atualização periódica nas fontes oficiais.

## Publicar na Vercel (plano gratuito)

Na Vercel, o site e a API rodam como funções, o acervo fica no **Turso** (SQLite na nuvem, plano gratuito de 5 GB) e os PDFs enviados ficam no **Vercel Blob** (1 GB grátis). A primeira abertura do site importa o acervo inicial (94 registros).

1. **Projeto:** no painel da Vercel, **Add New → Project**, importe o repositório do GitHub e defina **Root Directory** como `pesquisa_editais_software` (Framework Preset: **Other**). Cada novo commit na `main` publica automaticamente.
2. **Arquivos (Blob):** no painel da Vercel, abra o projeto → **Storage** → **Create** → **Blob**, com acesso **Public**, e conecte ao projeto. Isso cria `BLOB_READ_WRITE_TOKEN`.
3. **Banco (Turso):** em **Storage** (ou Marketplace), adicione **Turso** no plano gratuito e conecte ao projeto; ele cria `TURSO_DATABASE_URL` e `TURSO_AUTH_TOKEN`. Se preferir criar o banco em turso.tech, copie a URL (`libsql://…`) e um token para essas duas variáveis.
4. **Variáveis** (Settings → Environment Variables, ambiente Production):
   - `ATLAS_ADMIN_USER` e `ATLAS_ADMIN_PASSWORD` (mínimo 10 caracteres): o acesso compartilhado da equipe;
   - `ATLAS_ADMIN_NAME` (opcional);
   - `CRON_SECRET`: um texto aleatório longo; autentica a atualização diária.
5. **Publicar:** em **Deployments**, use **Redeploy** depois de criar as variáveis e conectar Blob e Turso. Acesse a URL de produção e entre com o usuário e a senha definidos.

Limites do plano gratuito:
- A atualização automática pelo PNCP roda **uma vez por dia, por volta das 7h** (limite do plano gratuito). O botão **Consultar agora** continua disponível.
- PDFs digitalizados (imagem) não passam por OCR: vão para **Revisão** para preenchimento manual.
- A tela consulta novidades a cada 30 segundos, em vez de atualizar instantaneamente.
- Os PDFs ficam acessíveis por um link difícil de adivinhar, sem login. Editais são documentos públicos.
- Trocar `ATLAS_ADMIN_PASSWORD` encerra as sessões abertas na próxima publicação.

## Usar o sistema

- **Mapa do Brasil / Lista:** os estados com editais ficam destacados. Cidades próximas são agrupadas na escala nacional; clique no agrupamento ou em **Região do acervo** para aproximar. Clique no marcador de uma cidade, no estado ou nos botões abaixo do mapa para filtrar os editais. Arraste o mapa e use a roda do mouse ou os controles de zoom. **Brasil** e o botão de enquadramento voltam à vista nacional. Filtros de software, situação, ano e documentos continuam disponíveis.
- **Enviar edital / Envios:** selecione ou arraste PDFs de até 50 MB. A leitura acontece no servidor, sem enviar documentos a serviços de IA. Documentos reconhecidos com confiança entram automaticamente no mapa. Ambiguidade, documentos incompletos e memoriais técnicos ficam aguardando revisão.
- **Revisão:** confirme cidade/UF, objeto, categorias, prazo, situação e plataforma da disputa. Os campos podem ser corrigidos depois em **Editar dados**. Novas cidades aparecem no mapa automaticamente; não entram no monitoramento periódico até serem selecionadas em Atualizações.
- **Atualizações:** consulte a última tentativa, o último sucesso, falhas e quantidades; execute uma consulta manual ou escolha as cidades monitoradas. A atualização automática roda uma vez por dia e inclui, por padrão, as nove cidades da pesquisa.
- **Exportar acervo:** baixe um CSV com os registros atuais, situações, prazos e instruções de participação.

PDFs digitalizados (imagem, sem texto) não passam por OCR na Vercel e vão para revisão. A leitura limita-se a 500 páginas; documentos maiores exigem revisão. Não há extração perfeita de qualquer PDF: o usuário pode completar manualmente os campos mesmo quando a leitura falha.

O mapa usa limites estaduais do IBGE e coordenadas municipais do conjunto `kelvins/municipios-brasileiros`, identificadas pelo código IBGE e UF. A base de 27 estados e 5.571 municípios está incluída em `assets/brazil-geography.json`; a visualização não consulta serviços de mapas externos durante o uso. Os marcadores indicam a localização da cidade, não o endereço do órgão. Cidades sem coordenadas disponíveis ficam sinalizadas e podem ser selecionadas pela lista abaixo do mapa.

A cartografia também inclui países vizinhos do conjunto público Natural Earth e limites territoriais dos nove municípios inicialmente pesquisados, obtidos no IBGE. A vista regional mostra esses limites quando disponíveis; cidades adicionadas posteriormente usam seus marcadores geográficos. Estados são destacados de acordo com a quantidade de registros no filtro atual. O mapa mostra escala aproximada, orientação norte e resumo do filtro. A fonte Inter fica hospedada no próprio sistema, com sua licença OFL em `assets/fonts/`.

## Situação e participação

As situações incluem recebimento de propostas, prazo vigente no documento, recebimento ainda não iniciado, encerrado, suspenso, cancelado/revogado, resultado publicado e a confirmar. Datas e horas são interpretadas no horário de Brasília. Suspensão e cancelamento prevalecem sobre um prazo futuro. Um prazo sem horário que termine hoje requer confirmação.

Cada registro mostra quando a fonte foi consultada. Um prazo extraído de PDF, sem consulta atual que o confirme, aparece como prazo vigente no documento. A publicação de uma retificação pode alterar o recebimento; consulte a fonte e a plataforma antes de enviar proposta. Dados ausentes não são tratados como confirmação de abertura.

“Como participar” indica a plataforma identificada e o caminho de credenciamento, proposta, habilitação e sessão de lances. Onde a plataforma não pôde ser identificada, o cadastro orienta consultar o edital. A equipe pode registrar instruções específicas na revisão. Licitações recebem propostas de empresas; o cadastro na plataforma não substitui o envio da proposta.

## Integrações e cobertura

- **PNCP:** busca licitações de software, sistemas informatizados e serviços de TI nas cidades selecionadas; adiciona registros recentes (janela de 180 dias), inclui processos ainda vigentes e atualiza registros encontrados. Confere diretamente até 25 processos com prazo futuro por ciclo para atualizar situação, prazo, plataforma e link do edital. Busca até três páginas de 50 resultados por cidade/termo. Conserva números e categorias revisados pela equipe e evita duplicidades pelos identificadores PNCP.
- **Portais municipais:** consulta a situação dos processos municipais já cadastrados, quando o HTML informa o estado em formato reconhecido. Novos processos municipais entram pela publicação no PNCP ou pelo envio de PDF. Portais que exigem interação, CAPTCHA ou formatos diferentes aparecem com consulta manual pendente; não são considerados atualizados com sucesso.
- **PCI Concursos:** o MCP disponível oferece concursos de carreira e provas, sem ferramenta de busca de licitações de software. Por isso fica fora do catálogo, conforme o escopo escolhido.

Falhas de rede e indisponibilidade são registradas. Elas não apagam o acervo nem substituem o último sucesso por uma confirmação falsa. A tela consulta novidades a cada 30 segundos.

O filtro considera o objeto da contratação: uma referência a um departamento de TI não basta para inclusão. Obras de pintura/reforma e gerenciamento de combustíveis sem fornecimento de software ficam fora. Resultados automáticos reclassificados fora do escopo saem da visualização e permanecem registrados internamente para auditoria; registros da pesquisa e revisões da equipe são preservados.

O acervo inicial reúne **94 registros**, sendo **38 editais**, 53 contratações diretas/avisos e três de escopo a confirmar, com 27 referências a PDFs salvos. A pesquisa histórica foi consultada em **30/11/2026**, com recorte **30/11/2021 a 30/11/2026**. A cobertura de 2021–2022 é parcial. A sincronização contínua acompanha novas publicações e não completa automaticamente todo o histórico de cada município.

## Cópia de segurança

O acervo fica no Turso e os PDFs enviados no Vercel Blob. Use **Exportar acervo** periodicamente para guardar um CSV dos registros. O plano gratuito do Turso mantém restauração de apenas um dia.

## Desenvolvimento e verificação

Requer Node.js 24 (`npm install`) e Python com `pip install -r requirements.txt`. Localmente, o banco é um arquivo SQLite em `data/` e os PDFs enviados ficam em `data/uploads/`. Com `.env` configurado (copie de `.env.example`):

```sh
npm start
npm test
npm run test:browser
```

No PowerShell com restrição de scripts, use `npm.cmd`. A interface depende do servidor; abrir `index.html` como arquivo não fornece autenticação, uploads ou atualização. O teste de navegador usa Chrome instalado, perfil isolado e sem janela visível; as capturas ficam em `.preview/`.

Os testes verificam autenticação, proteção dos documentos, upload real, classificação de cidade/módulos, revisão, deduplicação concorrente, edição concorrente, persistência após reiniciar e sincronização com fontes simuladas (incluindo suspensão e falha de rede). O teste de navegador exercita login, mapa, lista, envios, revisão e layout móvel.
