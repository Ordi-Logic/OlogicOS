export default function Workspace({ initialInstanceId }: { initialInstanceId?: string }) {
  return <div data-testid="fake-workspace" className="p-4 text-hud-text">fakesrc:{initialInstanceId}</div>;
}
