import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useOutputPlace } from "./outputPlace";

afterEach(cleanup);

/** Une sortie de 20 px par ligne, dans un cadre de 100. */
function Output({ id, running = false, lines }: { id: string; running?: boolean; lines: number }) {
  const place = useOutputPlace(id, running, "ligne\n".repeat(lines));
  return <pre data-testid="sortie" onScroll={place.onScroll} ref={(pre) => {
    if (pre) Object.defineProperties(pre, {
      scrollHeight: { value: lines * 20, configurable: true }, clientHeight: { value: 100, configurable: true },
    });
    place.ref.current = pre;
  }} />;
}
const sortie = () => screen.getByTestId("sortie");
const lire = (top: number) => { sortie().scrollTop = top; fireEvent.scroll(sortie()); };

describe("place de lecture dans la sortie d'une commande", () => {
  it("suit la fin tant que la commande tourne, jusqu'à ce qu'on remonte", () => {
    const view = render(<Output id="suivie" running lines={20} />);
    expect(sortie().scrollTop).toBe(400);
    view.rerender(<Output id="suivie" running lines={30} />);
    expect(sortie().scrollTop).toBe(600);
    lire(120);
    view.rerender(<Output id="suivie" running lines={40} />);
    expect(sortie().scrollTop).toBe(120);
    lire(700); // de retour à la fin
    view.rerender(<Output id="suivie" running lines={50} />);
    expect(sortie().scrollTop).toBe(1000);
  });

  it("retrouve sa place quand la rangée est refaite, sans la prêter à une autre", () => {
    const view = render(<Output id="relue" lines={30} />);
    expect(sortie().scrollTop).toBe(0);
    lire(240);
    view.unmount();
    render(<Output id="relue" lines={30} />);
    expect(sortie().scrollTop).toBe(240);
    cleanup();
    render(<Output id="une autre" lines={30} />);
    expect(sortie().scrollTop).toBe(0);
  });
});
