'use client';
import React, { useState } from 'react';
import { usePathname } from 'next/navigation';
import Layout from '../components/template';
import Header from '../components/Header';
import Projects from '../projects';
import FullCrunchMap from '../components/map/FullCrunchMap';

function LP() {
  return (
    <Layout>
      <div className='w-full grid grid-cols-1 sm:grid-cols-7 max-w-4xl text-left text-[1.2rem] text-offWhite font-[Redaction10] h-fit'>
        <div className='sm:col-span-5 sm:col-start-2 bg-offBlack p-[10px]'>
          <div className='my-10'>
            <FullCrunchMap
              connectProjects
              className='w-[90%] mx-auto h-[500px] pb-10'
            />

            <p className='pt-10'>
              Graybox Arcade is a moving cabinet that brings experimental games
              into IRL places around Los Angeles. The arcade features work by
              artists exploring the potential of games as an art form.
            </p>
            <img
              src='/GrayBox_Person_Small.png'
              className='px-[15%] pt-[5%]'
            ></img>
          </div>

          <div className='my-10'>
            <p>
              We are inspired by, and in conversation with a variety of spaces
              for art and games:
            </p>
            {[
              { name: 'UCLA Game Lab', href: 'https://games.ucla.edu' },
              { name: "Boshi's Place", href: 'https://boshis.place/' },
              { name: 'Killscreen', href: 'https://killscreen.com/' },
              { name: 'Glitch City', href: 'https://glitch.city/' },
              { name: 'Babycastles', href: 'https://babycastles.com/' },
              { name: 'LIKELIKE', href: 'https://likelike.org/' },
              { name: 'Hand Eye Society', href: 'https://handeyesociety.com/' },
            ].map((project) => {
              return (
                <p key={project.name} className='pl-5'>
                  <a
                    target='_blank'
                    className='text-grayboxYellow hover:underline no-underline'
                    href={project.href}
                  >
                    {project.name}
                  </a>
                </p>
              );
            })}
          </div>

          <div className='my-10'>
            <p>Graybox Arcade is run by:</p>
            <p className='pl-5 text-grayboxYellow hover:underline no-underline'>
              <a target='_blank' href='https://vinnyroca.info'>
                Vinny Roca
              </a>
            </p>
            <p className='pl-5 text-grayboxYellow hover:underline no-underline'>
              <a target='_blank' href='https://aidanstrong.info'>
                Aidan Strong
              </a>
            </p>
          </div>
        </div>
        <div></div>
      </div>
    </Layout>
  );
}

export default LP;
