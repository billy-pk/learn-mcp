// Lets the tests import the migration file's text: import sql from "../migrations/x.sql?raw".
declare module "*?raw" {
  const text: string;
  export default text;
}
