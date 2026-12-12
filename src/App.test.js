import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from './App';

test('renders the application shell', async () => {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>
  );
  // The app renders the premium shell (Navbar + page + Footer) for logged-out users.
  await waitFor(() => expect(document.querySelector('.bq-page')).toBeInTheDocument());
  expect(document.querySelector('.bq-nav')).toBeInTheDocument();
});
