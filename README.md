# FaceAccess AI — protótipo local

Aplicação local em React + TypeScript + Vite. Mantém a detecção/comparação facial no navegador com `@vladmandic/face-api`; a administração e o histórico usam uma API Node local e SQLite.

A interface usa a identidade **Midnight Cobalt**: fundo `#080D1A`, superfícies `#111B30`, azul de ação `#315BFF`, azul de apoio `#8AB4FF` e estados de sucesso/erro com cores moderadas. A tela da câmera e o painel administrativo compartilham os mesmos tokens visuais; o reconhecimento e seus parâmetros permanecem inalterados.

## Iniciar a aplicação pronta no Windows

1. Instale Node.js 24 ou superior e confira que `node` funciona no PowerShell.
2. Dê dois cliques em `Iniciar-FaceAccess.cmd`.
3. Abra o endereço que aparece na janela do servidor. A porta pode mudar para a próxima livre. Mantenha a janela aberta enquanto usar o app.
4. Permita a câmera no navegador quando solicitado. Use `127.0.0.1` ou `localhost`.

O servidor escuta somente no loopback deste computador. `Iniciar-FaceAccess.ps1` usa Node.js e não precisa baixar dependências para servir a pasta `dist`.

## Primeira configuração administrativa

Abra **Administração** e crie a conta inicial com um nome de usuário e uma senha de pelo menos 12 caracteres. A senha é transformada em hash com `scrypt` no servidor e não fica em texto puro, no código nem no armazenamento do navegador. Guarde a senha em um gerenciador; não há recuperação automática. Cada início do servidor encerra as sessões abertas. Use **Sair** para encerrá-la antes.

A API confere a sessão no servidor em todas as consultas, exclusões e operações administrativas. A interface sozinha não dá acesso aos dados. A configuração inicial só pode ocorrer uma vez; não apaga nem altera cadastros faciais existentes.

## Histórico

A API salva somente metadados em `data/faceaccess.sqlite`: data e hora UTC, tipo, pessoa e resultado. O painel exibe o horário local do computador, filtra por nome, período e resultado, mostra os mais recentes primeiro, pagina 20 registros e atualiza a cada 5 segundos. A tela não guarda fotos das tentativas.

Um rosto precisa permanecer detectado por ao menos três ciclos consecutivos antes de criar um evento. A aplicação registra ocorrências uma vez por estado de reconhecimento durante a presença; 5 segundos sem rosto reabrem a possibilidade de registrar uma nova visita e ajudam a evitar duplicações causadas por oscilações breves da detecção. Rostos ausentes não geram eventos. A API usa uma chave idempotente para impedir duplicação. Se a escrita falhar, a câmera segue funcionando e mostra um aviso; não afirma que o evento foi salvo.

## Diagnóstico local da imagem

Com a câmera ligada, o app analisa um quadro reduzido a 80×60 pixels no máximo uma vez por segundo. O cálculo fica no navegador e não salva nem envia o quadro. Mostra a contagem de rostos retornada pelo detector, luminância média (escala 0–255), uma estimativa de detalhe por variância do Laplaciano e orientações heurísticas. Os limites atuais (luminância abaixo de 65 ou acima de 220; variância de bordas abaixo de 18; rosto ocupando menos de 15% da altura) são provisórios, não calibrados para câmeras ou ambientes e não medem confiança nem precisão do reconhecimento. “Sem alerta” significa apenas que esses indicadores simples não acionaram um aviso; não garante que a imagem seja adequada.

O detector retorna uma lista de rostos e o overlay desenha uma caixa por detecção. Porém, o fluxo de identificação atual interrompe a comparação quando há mais de um rosto, e só compara um descritor quando existe exatamente um. Isso evita misturar identidades na interface e no histórico. Reconhecer cada pessoa separadamente exigiria definir como exibir e registrar múltiplos estados por presença; essa alteração não foi feita nesta etapa.

O painel administrativo permite apagar todo o histórico depois de digitar **APAGAR HISTÓRICO**. Essa operação não apaga as referências faciais. Para cópia de segurança, encerre o servidor e copie a pasta `data`; para exclusão controlada do histórico, use o painel autenticado.

## Desenvolvimento e testes

Requisitos: Node.js 24 ou superior e pnpm. Na pasta do projeto:

```powershell
pnpm install
pnpm dev
```

O modo de desenvolvimento abre o Vite em `http://127.0.0.1:5174` e a API em `http://127.0.0.1:4174`. Para atualizar a versão pronta:

```powershell
pnpm build
pnpm test
```

Os testes incluem integração da API/histórico e casos sintéticos do cálculo heurístico de imagem. Eles não substituem testes manuais com câmera, iluminação, ângulos e pessoas autorizadas.

Os modelos do reconhecedor estão em `public/models` e são copiados para `dist/models`. O teste da API usa banco temporário e remove os dados de teste ao terminar.

## Armazenamento, privacidade e limites

Descritores faciais e miniaturas 3×4 continuam no `localStorage` do navegador; as fotos originais são descartadas. O histórico SQLite não contém imagens nem descritores. Como o `localStorage` é separado por origem/porta, abra sempre a mesma origem usada para cadastrar as pessoas. Trocar a porta ou o hostname pode fazer o navegador mostrar um armazenamento local diferente; os dados antigos continuam na origem original.

O acesso administrativo é destinado a uma única máquina local. Sessões são mantidas em memória, protegidas por cookie `HttpOnly` e `SameSite=Strict`; o app deve ser servido apenas no loopback. Não use este servidor em rede compartilhada ou como sistema real de controle de acesso. Não há prova de vivacidade; o limiar `0.50` é experimental. Não use o reconhecimento para decisões de alto impacto nem alegue conformidade com LGPD sem avaliação própria.

O histórico permanece no SQLite até ser apagado pelo administrador ou manualmente com o servidor fechado. Defina um período de retenção adequado ao uso pretendido; esta versão não apaga eventos automaticamente.

A API usa `node:sqlite` integrado ao Node 24. A documentação dessa versão o classifica como Release Candidate. O runtime Node 24+ é, portanto, uma limitação e requisito explícito desta versão.

Modelos de `@vladmandic/face-api` v1.7.15; consulte `LICENSE-face-api.txt`.

