import { Button } from '@/components/ui/button';

export function ProjectCityCodeMapLink() {
  return (
    <Button asChild size="sm" variant="outline">
      <a href="vscode://atoaxis.atoaxis-vscode/project-intelligence/city/code-map">
        Open Code Map in VS Code
      </a>
    </Button>
  );
}
