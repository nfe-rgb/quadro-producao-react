# React + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend using TypeScript with type-aware lint rules enabled. Check out the [TS template](https://github.com/vitejs/vite/tree/main/packages/create-vite/template-react-ts) for information on how to integrate TypeScript and [`typescript-eslint`](https://typescript-eslint.io) in your project.

## Área PCP e cronograma semanal

- Acesse `/pcp` para a visão geral, `/pcp/cronograma` para a programação Plano/Real e `/pcp/avisos-tv` para administrar os avisos da TV. O acesso às rotas diretas exige autenticação; a administração de avisos e as confirmações/set-ups do cronograma permanecem restritas a administradores.
- Revisões confirmadas são snapshots imutáveis no banco. Set-ups ausentes não são presumidos como zero; configure cada transição máquina/OP de origem/OP seguinte no rascunho. Um set-up real só aparece quando apontado com horários e usuário.
- Para habilitar versões semanais e registros de set-up, aplique [`supabase/pcp_weekly_schedule.sql`](./supabase/pcp_weekly_schedule.sql) no SQL Editor do projeto Supabase. O cálculo de capacidade segue ciclo, cavidades e eficiência de 85% já usados pelo sistema; a execução usa sessões/paradas registradas e é limitada ao instante atual.

## Painel de TV e avisos de transição

- Abra `/tv` para a visualização somente leitura. Use `/tv?modo=ampliado` para exibir cinco máquinas por página, com alternância automática entre as duas páginas.
- Administradores autenticados configuram, editam e limpam avisos em `/pcp/avisos-tv`. Avisos de transição ficam vinculados às OPs atual e próxima; avisos gerais permanecem até serem limpos.
- Antes de usar o gerenciamento, aplique [`supabase/machine_tv_notices.sql`](./supabase/machine_tv_notices.sql) no SQL Editor do projeto Supabase. A TV lê os avisos anonimamente; as políticas do banco restringem gravação aos e-mails administradores.
