import React, { useState, useEffect } from 'react';
import './MGallery.css';
import { Link } from 'react-router-dom';
import api from '../lib/api';

import Banner from '../images/background2.jpg';
import CardMain from '../components/CardMain';
import MainRightTop from '../components/MainRightTop';
import MainRightBottom from '../components/MainRightBottom';

function MGallery({ user }) {
  const [items, setItems] = useState([]);

  useEffect(() => {
    const fetchItems = async () => {
      try {
        const response = await api.get('/items');
        setItems(response.data);
      } catch (error) {
        console.error('Error fetching items:', error);
      }
    };

    fetchItems();
  }, []);

  const handleDelete = async (id) => {
    if (window.confirm('Are you sure you want to delete this item?')) {
      try {
        await api.delete(`/items/${id}`);
        setItems(items.filter(item => item.id !== id));
      } catch (error) {
        console.error('Error deleting item:', error);
      }
    }
  };

  return (
    <div className='mainContainer'>
        <div className="left">
            <div className="banner" style={{
                background: `url(${Banner})`,
                backgroundRepeat: 'no-repeat',
                backgroundPosition: 'center',
                backgroundSize: 'cover',
                }}>
                <div className="textcontainer">
                    <h1 className="luminance-text">Real-time Auction</h1>
                    <h2 className="luminance-text">Using Predictive Bidding</h2>
                    <p>By Anuj Ghosh</p>
                    <div className="bid">
                        <Link to={`/bid/${items[0]?.id}`} className="button1">Bid Now</Link>
                        <p>Ending In: <span>2d:15h:20m</span></p>
                    </div>
                </div>
            </div>

            <div className="cards">
                <div className="filters">
                    <div className="popular">
                        <h2>Feed</h2>
                    </div>
                    <div className="filter_buttons">
                        <Link to="/gallery" className="button1">All</Link>
                        <a href="example" className="button2">Illustration</a>
                        <a href="example" className="button2">Art</a>
                        <a href="example" className="button2">Games</a>
                    </div>
                </div>

                <main>
                    {items.map((item) => (
                        <CardMain
                            key={item.id}
                            id={item.id}
                            imgSrc={item.image}
                            title={item.title}
                            hearts={item.hearts}
                            currentBid={item.currentBid}
                            previousBid={item.previousBid}
                            predictedStartingPrice={item.predictedStartingPrice}
                            listDate={item.listDate}
                            onDelete={() => handleDelete(item.id)}
                            user={user}
                        />
                    ))}
                </main>
            </div>
        </div>
        <div className="right">
            <MainRightTop />
            <MainRightBottom />
        </div>
    </div>
  );
}

export default MGallery;
