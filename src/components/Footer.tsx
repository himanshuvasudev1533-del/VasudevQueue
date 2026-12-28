interface FooterProps {
  completedCount: number;
  tvUrl: string;
}

export function Footer({ completedCount, tvUrl }: FooterProps) {
  return (
    <footer>
      Aaj dekhe gaye patient: <span id="done">{completedCount}</span>
      <br />
      Wi-Fi TV ka address: <b id="tvurl">{tvUrl}</b>
    </footer>
  );
}
