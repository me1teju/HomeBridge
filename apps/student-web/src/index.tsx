import { render } from 'solid-js/web';
import App from './App.tsx';
import './styles.css';
import { startApp } from './lib/app.ts';
import { keepScreenOn } from './lib/wakeLock.ts';

const root = document.getElementById('root')!;

function start() {
  startApp();
  keepScreenOn();
  root.textContent = '';
  render(() => <App />, root);
}

// Two tabs would each hold their own copy of the sign-in and unpair the kiosk.
if (!navigator.locks) start();
else {
  root.textContent = 'Hello Bheta is already open in another window. Close it, then reload this page.';
  void navigator.locks.request('hb-kiosk', () => {
    start();
    return new Promise(() => {}); // held until the window closes
  });
}
