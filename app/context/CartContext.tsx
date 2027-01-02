"use client";

import { createContext, useContext, useEffect, useRef, useState, ReactNode } from "react";
import { Product } from "@/app/types/product";
import { MAX_PER_PRODUCT, MAX_PRODUCTS, MAX_UNITS, purchaseLimitError } from "@/lib/purchase-limits";

type CartItem = Product & {
  quantity: number;
};

interface CartContextType {
  cart: CartItem[];
  addToCart: (product: Product) => boolean;
  removeFromCart: (id: string | number) => void;
  updateQuantity: (id: string | number, quantity: number) => boolean;
  clearCart: () => void;
  syncCart: (items: Pick<Product, "id" | "name" | "price">[]) => void;
  totalPrice: number;
  totalItems: number;
  limitError: string | null; // si supera un tope de compra
  limitNotice: string | null; // si recortamos un carrito guardado
  isCartOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

// El carrito guardado puede ser de una versión vieja del sitio (precios como
// "$9.000", sin stock) o estar roto: nos quedamos solo con lo que sirve
function parseSavedCart(saved: unknown): CartItem[] {
  if (!Array.isArray(saved)) return [];

  const items = new Map<string, CartItem>();
  for (const item of saved) {
    if (!item || typeof item !== "object" || !["string", "number"].includes(typeof item.id)) continue;

    const id = String(item.id);
    const quantity = Math.max(1, Math.floor(Number(item.quantity)) || 1);
    const price =
      typeof item.price === "string" && isNaN(Number(item.price))
        ? Number(item.price.replace(/\D/g, ""))
        : Number(item.price);
    const stock = Math.floor(Number(item.stock ?? NaN));
    const image = typeof item.image === "string" && /^\/(?!\/)/.test(item.image) ? item.image : "";

    items.set(id, {
      ...item,
      name: typeof item.name === "string" ? item.name : "Producto",
      price: Number.isFinite(price) && price > 0 ? price : 0,
      image,
      quantity: quantity + (items.get(id)?.quantity ?? 0),
      // Sin dato de stock no dejamos sumar más unidades de las que ya eligió
      stock: stock >= 0 ? stock : quantity,
    });
  }
  return [...items.values()];
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCartState] = useState<CartItem[]>([]);
  const [limitNotice, setLimitNotice] = useState<string | null>(null);

  // El estado recién cambia en el próximo render. La ref tiene siempre el último
  // carrito, para saber en el momento si un cambio entró en los topes
  const cartRef = useRef<CartItem[]>([]);
  const setCart = (change: CartItem[] | ((prevCart: CartItem[]) => CartItem[])) => {
    cartRef.current = typeof change === "function" ? change(cartRef.current) : change;
    setCartState(cartRef.current);
  };
  const [isCartOpen, setIsCartOpen] = useState(false);

  useEffect(() => {
    const savedCart = localStorage.getItem("datawave-cart");
    if (savedCart) {
      try {
        const saved = parseSavedCart(JSON.parse(savedCart));
        // Un carrito anterior a los topes puede tener más unidades: las bajamos y avisamos
        if (saved.some((item) => item.quantity > MAX_PER_PRODUCT)) {
          setLimitNotice(
            `Podés llevar hasta ${MAX_PER_PRODUCT} unidades de cada producto por compra. Ajustamos las cantidades de tu carrito: revisalas antes de seguir.`
          );
        }
        setCart(saved.map((item) => ({ ...item, quantity: Math.min(item.quantity, MAX_PER_PRODUCT) })));
      } catch (e) {
        console.error("Error al cargar el carrito", e);
      }
    }
  }, []);

  useEffect(() => {
    localStorage.setItem("datawave-cart", JSON.stringify(cart));
  }, [cart]);

  // Devuelve true si pudo agregar, false si chocó con el stock o con un tope de compra
  const addToCart = (product: Product): boolean => {
    const stock = Number(product.stock ?? 0);
    let added = true;

    setCart((prevCart) => {
      const units = prevCart.reduce((acc, item) => acc + item.quantity, 0);
      if (units >= MAX_UNITS) {
        added = false;
        return prevCart;
      }

      const existing = prevCart.find((item) => String(item.id) === String(product.id));

      if (existing) {
        if (existing.quantity >= Math.min(stock, MAX_PER_PRODUCT)) {
          added = false;
          return prevCart;
        }
        return prevCart.map((item) =>
          String(item.id) === String(product.id)
            ? { ...item, quantity: item.quantity + 1, stock }
            : item
        );
      }

      if (stock <= 0 || prevCart.length >= MAX_PRODUCTS) {
        added = false;
        return prevCart;
      }

      return [...prevCart, { ...product, stock, quantity: 1 }];
    });

    return added;
  };

  const removeFromCart = (id: string | number) => {
    setLimitNotice(null);
    setCart((prevCart) => prevCart.filter((item) => String(item.id) !== String(id)));
  };

  // Devuelve true si pudo aplicar la cantidad pedida, false si la topeó al stock o a los topes de compra
  const updateQuantity = (id: string | number, quantity: number): boolean => {
    if (quantity <= 0) {
      removeFromCart(id);
      return true;
    }

    setLimitNotice(null);
    let applied = true;
    const units = cartRef.current.reduce((acc, item) => acc + item.quantity, 0);

    setCart((prevCart) =>
      prevCart.map((item) => {
        if (String(item.id) !== String(id)) return item;
        const available = Math.min(
          Number(item.stock ?? 0),
          MAX_PER_PRODUCT,
          item.quantity + MAX_UNITS - units
        );
        if (quantity > available) {
          // Bajar la cantidad siempre se puede; subirla, hasta lo disponible. Nunca queda en 0
          applied = quantity < item.quantity;
          return { ...item, quantity: Math.min(quantity, Math.max(available, item.quantity)) };
        }
        return { ...item, quantity };
      })
    );

    return applied;
  };

  const clearCart = () => {
    setLimitNotice(null);
    setCart([]);
  };

  // Actualiza un carrito viejo con los nombres y precios vigentes que devuelve
  // el servidor, y saca los productos que ya no están en el catálogo
  const syncCart = (items: Pick<Product, "id" | "name" | "price">[]) => {
    setCart((prevCart) =>
      prevCart.flatMap((item) => {
        const current = items.find((i) => String(i.id) === String(item.id));
        return current ? [{ ...item, name: current.name, price: current.price }] : [];
      })
    );
  };

  const totalPrice = cart.reduce((acc, item) => {
    const priceNum = typeof item.price === "number" ? item.price : 0;
    return acc + priceNum * item.quantity;
  }, 0);

  const totalItems = cart.reduce((acc, item) => acc + item.quantity, 0);

  const limitError = purchaseLimitError(cart);

  const openCart = () => setIsCartOpen(true);
  const closeCart = () => setIsCartOpen(false);

  return (
    <CartContext.Provider
      value={{
        cart,
        addToCart,
        removeFromCart,
        updateQuantity,
        clearCart,
        syncCart,
        totalPrice,
        totalItems,
        limitError,
        limitNotice,
        isCartOpen,
        openCart,
        closeCart,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error("useCart debe usarse dentro de un CartProvider");
  }
  return context;
}