import React, { useState } from 'react';
import Icon from './Icon';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useCart } from '../context/CartContext';
import { isNativeApp } from '../utils/customer';
import { homeRestaurantId, homePath } from '../utils/entry';

function Navbar({ onCartClick }) {
  const { itemCount } = useCart();
  const [searchQuery, setSearchQuery] = useState('');
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const isHome = pathname === '/';
  const direct = Boolean(homeRestaurantId()); // came in through one restaurant's own link

  const handleSearch = (e) => {
    e.preventDefault();
    if (searchQuery.trim()) {
      navigate(`/search?q=${encodeURIComponent(searchQuery.trim())}`);
      setSearchQuery('');
    }
  };

  return (
    <nav className="navbar">
      <div className="navbar-container">
        <Link to={homePath()} className="navbar-brand">
          <img className="brand-logo" src="/applogo.png" alt="App-Thru" />
          <span className="brand-text">App-Thru</span>
        </Link>

        <form className="navbar-search" onSubmit={handleSearch} style={direct ? { visibility: 'hidden' } : undefined}>
          <span className="search-icon"><Icon name="search" size={18} /></span>
          <input
            type="text"
            placeholder="Search for food, restaurants..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </form>

        <div className="navbar-actions">
          {isHome && !isNativeApp() && <Link to="/register" className="nav-link nav-link-register">List Your Restaurant</Link>}
          <Link to="/rewards" className="nav-link">Rewards</Link>
          <Link to="/orders" className="nav-link">Orders</Link>
          {isNativeApp() && <Link to="/account" className="nav-link nav-account" aria-label="Account"><Icon name="user" size={22} /></Link>}
          <button className="cart-button" onClick={onCartClick}>
            <span className="cart-icon"><Icon name="cart" size={22} /></span>
            {itemCount > 0 && <span className="cart-badge">{itemCount}</span>}
          </button>
        </div>
      </div>
    </nav>
  );
}

export default Navbar;
