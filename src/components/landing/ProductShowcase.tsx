import { ProductDemo } from './ProductDemo';

export function ProductShowcase() {
  return (
    <section id="product" className="kl-showcase" aria-labelledby="kl-product-title">
      <div className="kl-container">
        <div className="kl-showcase-head">
          <h2 id="kl-product-title" className="kl-showcase-title">
            Ask. Watch it think. <span className="kl-serif-accent">Check the sources.</span>
          </h2>
          <p className="kl-showcase-note">
            A simulated session showing the real workspace’s thinking, search and citation views.
          </p>
        </div>
        <div className="kl-showcase-frame">
          <ProductDemo />
        </div>
      </div>
    </section>
  );
}
