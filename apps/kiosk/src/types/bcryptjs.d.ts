// bcryptjs 2.4.3 has no type file of its own. We only use compareSync,
// to check the kiosk unlock PIN against its scrambled (bcrypt) copy.
declare module 'bcryptjs' {
  export function compareSync(text: string, hash: string): boolean;
}
