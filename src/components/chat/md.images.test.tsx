import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLanguage } from "../../lib/i18n";
import { localImagePreviewUrl } from "../../lib/localImage";
import { onOpenPicture } from "../../lib/pictures";
import { MarkdownImage, MD_COMPONENTS, MdBody } from "./md";

vi.mock("../../lib/localImage", () => ({ localImagePreviewUrl: vi.fn() }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("loads a local Markdown figure through the native image reader and releases it", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.mocked(localImagePreviewUrl).mockResolvedValue("blob:figure");
  const view = render(<MdBody text="![Figure](/Users/test/figure.png)" streaming={false}
    components={MD_COMPONENTS} remarkPlugins={[]} rehypePlugins={[]} />);
  expect(await screen.findByRole("img", { name: "Figure" })).toHaveAttribute("src", "blob:figure");
  expect(localImagePreviewUrl).toHaveBeenCalledWith("/Users/test/figure.png");
  view.unmount();
  expect(revoke).toHaveBeenCalledWith("blob:figure");
});

it("releases a late image result after unmounting", async () => {
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  let resolve!: (value: string) => void;
  vi.mocked(localImagePreviewUrl).mockReturnValue(new Promise(r => { resolve = r; }));
  const view = render(<MarkdownImage src="/Users/test/figure.png" />);
  view.unmount(); resolve("blob:late");
  await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:late"));
});

it("reports an unreadable file instead of leaving a broken image", async () => {
  vi.mocked(localImagePreviewUrl).mockRejectedValue(new Error("missing"));
  setLanguage("fr");
  render(<MarkdownImage src="/Users/test/missing.png" alt="Figure" />);
  expect(await screen.findByText("Image indisponible : Figure")).toBeVisible();
  expect(screen.queryByRole("img")).toBeNull();
});

it("a web image that does not load is named instead of left broken", async () => {
  setLanguage("fr");
  render(<MarkdownImage src="https://exemple.org/absente.png" alt="Carte" />);
  fireEvent.error(screen.getByRole("img", { name: "Carte" }));
  expect(await screen.findByText("Image indisponible : Carte")).toBeVisible();
});

it("a figure opens in the viewer ; inside a link, the click belongs to the link", async () => {
  setLanguage("fr");
  const opened = vi.fn();
  const stop = onOpenPicture(opened);
  render(<MdBody text={"![Bilan](https://exemple.org/bilan.png)\n\n[![Badge](https://exemple.org/badge.png)](https://exemple.org)"}
    streaming={false} components={MD_COMPONENTS} remarkPlugins={[]} rehypePlugins={[]} />);
  fireEvent.click(screen.getByRole("button", { name: "Agrandir Bilan" }));
  expect(opened.mock.calls[0][0]).toMatchObject({ start: 0, pictures: [{ name: "Bilan", src: "https://exemple.org/bilan.png" }] });
  expect(screen.getByRole("img", { name: "Badge" }).closest("button")).toBeNull();
  stop();
});
